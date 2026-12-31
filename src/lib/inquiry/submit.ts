/**
 * 공개 문의 제출 코어 — 무인증 경로이므로 클라이언트가 보낸 spaceId·brandId 는 받지 않고
 * formUuid 로 폼 행을 찾아 서버에서 결정한다.
 *
 * 제한(계획 §스팸·제한):
 * - IP 는 `x-vercel-forwarded-for` 만 신뢰한다(Vercel 이 설정·덮어씀). 없으면(로컬) x-real-ip → 'unknown' 한 버킷.
 *   x-forwarded-for 는 클라이언트가 주입할 수 있어 쓰지 않는다.
 * - IP 제한 초과는 **저장하지 않고 거부**. 카운트와 저장을 한 트랜잭션에서 advisory lock 으로 직렬화해
 *   동시 요청이 한도를 넘기지 못하게 한다.
 * - 폼 전체 상한은 정상 문의를 스팸으로 돌리지 않는다: 시간당 60건 초과분은 NEEDS_REPLY 로 저장하되 AI 생략,
 *   하루 500건 초과만 거부.
 * - 스팸 의심(함정칸·너무 빠름·연속 제출)은 SPAM_SUSPECTED 로 저장(본문 1,000자), AI·Slack 없음.
 *
 * ponytail: 폼 시간당·하루 상한은 IP 락과 별개라 동시 요청에서 몇 건 초과할 수 있다(비용 보호용 소프트 상한).
 * 정확한 상한이 필요하면 폼 단위 advisory lock 을 추가한다.
 * InquiryFollowupLog 는 보충 질문(2단계) 예산·IP 제한 전용이라 제출 경로에서는 쓰지 않는다.
 */
import { isSpaceOwnerWithdrawing } from '@/lib/account/withdrawn'
import crypto from 'node:crypto'
import { isIP } from 'node:net'
import { prisma } from '@/lib/prisma'
import { assertDeckWritable } from '@/lib/billing/entitlement'
import { hashIp } from '@/lib/sc/utm'
import { buildInquiryContact, inquiryHmac } from '@/lib/inquiry/pii'
import { encryptPii } from '@/lib/del/encryption'
import { issueAttachGrant } from '@/lib/inquiry/attachments/grant'
import { attachmentsClientConfig } from '@/lib/inquiry/attachments/policy'
import { memberInquiryFormId } from '@/lib/inquiry/app-form'
import { loadFormIdentitySecret, verifyInquiryIdentity } from '@/lib/inquiry/identity'
import type { IdentityClaims } from '@/lib/inquiry/identity-claims'
import { verifyFaqTurn } from '@/lib/inquiry/chat-sign'
import { incrementChatStat } from '@/lib/inquiry/chat-stats'
import { getInquirySettings } from '@/lib/inquiry/categories'
import { loadRequiredInfo } from '@/lib/inquiry/brand-setting'
import {
  detectFormSpam,
  isConsecutiveSubmit,
  ipLimitExceeded,
  FORM_HOURLY_CAP,
  FORM_DAILY_CAP,
  type SpamReason,
} from '@/lib/inquiry/spam'
import {
  inquiryFormFieldsSchema,
  type InquiryFormFields,
  type PublicInquirySubmission,
} from '@/lib/validations/inquiry'
import { asGapReason, type IntakeGapReason } from '@/lib/inquiry/intake-gap'
import type { InquiryConversationStatus, Prisma } from '@/generated/prisma/client'

export const INQUIRY_DECK_ID = 'inquiry'
const SPAM_BODY_MAX = 1000
const SPAM_DAILY_CAP = 1000
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const FAQ_DUP_WINDOW_MS = 2 * HOUR_MS

export type SubmitResult =
  | {
      ok: true
      conversationId: string
      status: InquiryConversationStatus
      /** 사진 업로드 허가 — 서명 확인된 접수 + 허용 Space 에만. 스팸 판정 건도 동일 */
      attachUpload?: { token: string; expiresAt: string }
    }
  | {
      ok: false
      reason:
        | 'NOT_FOUND'
        | 'WRITE_BLOCKED'
        | 'RATE_LIMITED'
        | 'DAILY_CAP'
        | 'IDENTITY_REQUIRED'
        | 'IDENTITY_INVALID'
    }
  | { ok: false; reason: 'INVALID'; message: string }

/** 확인된 고객 문맥은 암호화하고 고객 해시는 Space·서명 제공자별로 분리한다. */
export function identityColumns(spaceId: string, claims: IdentityClaims, now: Date) {
  const context = encryptPii(
    JSON.stringify({
      uid: claims.uid,
      account: claims.account ?? null,
      accountId: claims.accountId ?? null,
      page: claims.page ?? null,
    })
  )
  return {
    identityVerifiedAt: now,
    customerContextEnc: context.encrypted,
    customerContextIv: context.iv,
    customerKeyHash: inquiryHmac(`${spaceId}:signed:${claims.uid}`),
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isStr = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max

/** 위젯이 보낸 chat 메타 파싱 — 형식이 깨졌으면 null(접수는 계속한다). 턴 하나라도 깨지면 chat 메타 전체를 버리는 건 의도다 */
export function parseChatMeta(raw: unknown): {
  chatId: string
  faqTurns: { q: string; a: string; sig: string }[]
  intakeReason: IntakeGapReason | null
} | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const { chatId, faqTurns, intakeReason } = raw as Record<string, unknown>
  if (typeof chatId !== 'string' || !UUID_RE.test(chatId)) return null
  if (!Array.isArray(faqTurns) || faqTurns.length > 3) return null
  const turns: { q: string; a: string; sig: string }[] = []
  for (const t of faqTurns) {
    if (!t || typeof t !== 'object') return null
    const { q, a, sig } = t as Record<string, unknown>
    if (!isStr(q, 1000) || !isStr(a, 2000) || !isStr(sig, 200)) return null
    turns.push({ q, a, sig })
  }
  // 허용 밖 사유(pii·policy 등)는 메타를 버리지 않고 null 로만 본다
  return { chatId, faqTurns: turns, intakeReason: asGapReason(intakeReason) }
}

/**
 * IPv6 는 /64 접두(대개 한 가입자에게 할당되는 단위)로 묶는다 — 같은 가입자가 주소를 바꿔 제한을 우회하지 못하게.
 * `::` 압축을 펼친 뒤 앞 4 hextet 만 쓰고, IPv4-mapped(::ffff:a.b.c.d)는 IPv4 로 돌린다. IP 가 아니면 그대로 반환.
 */
export function normalizeIp(raw: string): string {
  const ip = raw.split('%')[0]!.trim().toLowerCase()
  if (isIP(ip) !== 6) return ip
  let text = ip
  const tail = text.match(/(\d+\.\d+\.\d+\.\d+)$/)
  if (tail) {
    const o = tail[1]!.split('.').map(Number)
    text =
      text.slice(0, -tail[1]!.length) +
      `${((o[0]! << 8) | o[1]!).toString(16)}:${((o[2]! << 8) | o[3]!).toString(16)}`
  }
  const [head = '', rest] = text.split('::')
  const h = head ? head.split(':') : []
  const t = rest === undefined ? [] : rest ? rest.split(':') : []
  const groups = rest === undefined ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t]
  const n = groups.map((g) => parseInt(g, 16))
  if (n.slice(0, 5).every((x) => x === 0) && n[5] === 0xffff) {
    return `${n[6]! >> 8}.${n[6]! & 255}.${n[7]! >> 8}.${n[7]! & 255}`
  }
  return `${n
    .slice(0, 4)
    .map((x) => x.toString(16).padStart(4, '0'))
    .join(':')}::/64`
}

/**
 * 신뢰 가능한 클라이언트 IP 해시. 헤더가 없으면 'unknown' 한 버킷.
 * Vercel 위(process.env.VERCEL)에서는 x-vercel-forwarded-for 만 신뢰한다 — x-real-ip 등은 플랫폼 보장이 불확실.
 * 그 밖(로컬·테스트)에서만 x-real-ip 로 폴백한다.
 */
export function inquiryIpHash(headers: Pick<Headers, 'get'>): string {
  const vercel = headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim()
  const ip = vercel || (process.env.VERCEL ? '' : headers.get('x-real-ip')?.trim()) || ''
  return ip ? hashIp(normalizeIp(ip)) : 'unknown'
}

/** 추가 질문 답을 폼 설정과 대조해 정규화한다. 알 수 없는 id·형식 오류는 메시지 반환 */
function checkAnswers(
  fields: InquiryFormFields,
  input: PublicInquirySubmission
):
  | { ok: true; answers: { id: string; label: string; value: string | number | boolean }[] }
  | { ok: false; message: string } {
  if (fields.phone.enabled && fields.phone.required && !input.phone) {
    return { ok: false, message: '연락처를 입력해 주세요' }
  }
  if (fields.company.enabled && fields.company.required && !input.company) {
    return { ok: false, message: '회사·기관명을 입력해 주세요' }
  }
  const given = input.answers ?? {}
  const known = new Set(fields.questions.map((q) => q.id))
  if (Object.keys(given).some((id) => !known.has(id))) {
    return { ok: false, message: '알 수 없는 질문입니다' }
  }
  const answers: { id: string; label: string; value: string | number | boolean }[] = []
  for (const q of fields.questions) {
    const v = Object.hasOwn(given, q.id) ? given[q.id] : undefined
    const empty = v === undefined || v === '' || (q.type === 'checkbox' && v === false)
    if (empty) {
      if (q.required) return { ok: false, message: `"${q.label}" 항목을 입력해 주세요` }
      continue
    }
    const valid =
      q.type === 'short'
        ? typeof v === 'string'
        : q.type === 'number'
          ? typeof v === 'number' && Number.isFinite(v)
          : q.type === 'select'
            ? typeof v === 'string' && q.options.includes(v)
            : v === true
    if (!valid) return { ok: false, message: `"${q.label}" 항목 값이 올바르지 않습니다` }
    answers.push({ id: q.id, label: q.label, value: v })
  }
  return { ok: true, answers }
}

export async function submitInquiry(args: {
  formUuid: string
  input: PublicInquirySubmission
  headers: Pick<Headers, 'get'>
  now?: Date
}): Promise<SubmitResult> {
  const now = args.now ?? new Date()
  const nowMs = now.getTime()

  // spaceId·brandId 는 폼 행에서만 얻는다(클라이언트 값 무시)
  const form = await prisma.inquiryForm.findUnique({
    where: { uuid: args.formUuid },
    select: {
      id: true,
      spaceId: true,
      brandId: true,
      isActive: true,
      fields: true,
      identityRequired: true,
    },
  })
  if (!form || !form.isActive) return { ok: false, reason: 'NOT_FOUND' }

  // 덱이 꺼진(또는 없는) Space 는 접수하지 않는다
  const instance = await prisma.deckInstance.findUnique({
    where: { spaceId_deckAppId: { spaceId: form.spaceId, deckAppId: INQUIRY_DECK_ID } },
    select: { isActive: true },
  })
  // 덱이 꺼졌거나 소유자 전원이 탈퇴 신청한 공간은 접수하지 않는다
  if (!instance?.isActive || (await isSpaceOwnerWithdrawing(form.spaceId)))
    return { ok: false, reason: 'NOT_FOUND' }

  const parsedFields = inquiryFormFieldsSchema.safeParse(form.fields)
  if (!parsedFields.success) return { ok: false, reason: 'NOT_FOUND' }
  const checked = checkAnswers(parsedFields.data, args.input)
  if (!checked.ok) return { ok: false, reason: 'INVALID', message: checked.message }

  let identity: IdentityClaims | null = null
  if (args.input.identity !== undefined) {
    const secret = await loadFormIdentitySecret(form.id)
    if (secret) {
      const verified = verifyInquiryIdentity(args.input.identity, secret, nowMs)
      if (!verified.ok) {
        return {
          ok: false,
          reason: form.identityRequired ? 'IDENTITY_REQUIRED' : 'IDENTITY_INVALID',
        }
      }
      identity = verified.claims
    }
  }
  if (form.identityRequired && !identity) return { ok: false, reason: 'IDENTITY_REQUIRED' }
  // 동의 생략은 서비스 안 전용 폼에서 그 폼 키로 확인된 회원만
  if (!args.input.consent && !(identity && args.formUuid === memberInquiryFormId())) {
    return { ok: false, reason: 'INVALID', message: '개인정보 수집·이용에 동의해 주세요' }
  }

  if (await assertDeckWritable(form.spaceId, INQUIRY_DECK_ID)) {
    return { ok: false, reason: 'WRITE_BLOCKED' }
  }

  const ipHash = inquiryIpHash(args.headers)
  const signalReason = detectFormSpam({
    formUuid: args.formUuid,
    website: args.input.website,
    token: args.input.token,
    now: nowMs,
  })
  // 폼 설정에서 꺼진 항목은 값이 와도 버린다
  const phoneValue = parsedFields.data.phone.enabled ? args.input.phone : undefined
  const companyValue = parsedFields.data.company.enabled ? args.input.company : undefined
  const contact = buildInquiryContact({
    name: identity?.name?.trim() || args.input.name,
    email: identity?.email ?? args.input.email,
    phone: phoneValue,
  })
  const userAgent = args.headers.get('user-agent')?.slice(0, 300) || null

  // 보충 질문 답 — 브랜드 응대 설정 requiredInfo 의 id 만 인정(모르는 id·빈 답·중복은 버림).
  // 스팸 신호가 이미 있으면 어차피 저장하지 않으므로 조회도 생략한다.
  const followup: { id: string; label: string; question: string; answer: string }[] = []
  if (!signalReason && args.input.followup?.length) {
    const byId = new Map((await loadRequiredInfo(form.spaceId, form.brandId)).map((i) => [i.id, i]))
    for (const f of args.input.followup) {
      const item = byId.get(f.id)
      if (!item || !f.answer || followup.some((x) => x.id === f.id)) continue
      followup.push({
        id: f.id,
        label: item.label,
        question: item.publicQuestion,
        answer: f.answer,
      })
    }
  }

  // 고객이 고른 유형 — Space 활성 분류일 때만 인정(스팸 신호가 있으면 어차피 저장 안 하므로 조회 생략)
  let customerCategory: string | undefined
  if (!signalReason && args.input.categoryKey) {
    try {
      const { categories } = await getInquirySettings(form.spaceId)
      customerCategory = categories.find((c) => c.active && c.key === args.input.categoryKey)?.key
    } catch {
      // 접수는 막지 않는다 — 설정 조회가 실패하면 고객이 고른 유형만 무시한다
    }
  }
  // FAQ 기록 — 서버 서명이 맞는 턴만(위조·만료·다른 폼 제외)
  const chatMeta = signalReason ? null : parseChatMeta(args.input.chat)
  const verifiedTurns = (chatMeta?.faqTurns ?? []).filter((t) => {
    try {
      return verifyFaqTurn(args.formUuid, chatMeta!.chatId, t, nowMs)
    } catch {
      return false
    }
  })

  const result = await prisma.$transaction(async (tx): Promise<SubmitResult> => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${`inquiry-submit:${form.id}:${ipHash}`}))`

    const recent = (
      await tx.inquiryConversation.findMany({
        where: { formId: form.id, ipHash, createdAt: { gte: new Date(nowMs - HOUR_MS) } },
        select: { createdAt: true },
      })
    ).map((r) => r.createdAt)
    if (ipLimitExceeded(recent, nowMs)) return { ok: false, reason: 'RATE_LIMITED' }

    // 동의 생략(확인된 회원)은 요약·동의 단계가 없어 연달아 남기는 것이 정상이다 — 연속 판정만 뺀다
    const spamReason: SpamReason | null =
      signalReason ??
      (args.input.consent && isConsecutiveSubmit(recent, nowMs) ? 'consecutive' : null)

    // 정상 문의 상한은 스팸 행을 세지 않는다(스팸이 정상 접수를 막지 못하게). 스팸은 DB 보호용 별도 상한.
    const dayWhere = { formId: form.id, createdAt: { gte: new Date(nowMs - DAY_MS) } }
    if (spamReason) {
      const spamDay = await tx.inquiryConversation.count({
        where: { ...dayWhere, status: 'SPAM_SUSPECTED' },
      })
      if (spamDay >= SPAM_DAILY_CAP) return { ok: false, reason: 'DAILY_CAP' }
    } else {
      const formDay = await tx.inquiryConversation.count({
        where: { ...dayWhere, status: { not: 'SPAM_SUSPECTED' } },
      })
      if (formDay >= FORM_DAILY_CAP) return { ok: false, reason: 'DAILY_CAP' }
    }

    let overHourlyCap = false
    if (!spamReason) {
      const formHour = await tx.inquiryConversation.count({
        where: {
          formId: form.id,
          createdAt: { gte: new Date(nowMs - HOUR_MS) },
          status: { not: 'SPAM_SUSPECTED' },
        },
      })
      overHourlyCap = formHour >= FORM_HOURLY_CAP
    }

    const bodyText = spamReason
      ? Array.from(args.input.body).slice(0, SPAM_BODY_MAX).join('')
      : args.input.body
    const status: InquiryConversationStatus = spamReason ? 'SPAM_SUSPECTED' : 'NEEDS_REPLY'
    // 같은 chatId 로 이미 접수된 건이 있으면 FAQ 기록을 버린다(한 대화로 여러 건 접수해 기록을 재사용하는 것 방지)
    let faqTurns = spamReason ? [] : verifiedTurns
    if (faqTurns.length) {
      const dup = await tx.inquiryMessage.findFirst({
        where: {
          direction: 'INBOUND',
          conversation: { formId: form.id },
          createdAt: { gte: new Date(nowMs - FAQ_DUP_WINDOW_MS) },
          aiMeta: { path: ['chatId'], equals: chatMeta!.chatId },
        },
        select: { id: true },
      })
      if (dup) faqTurns = []
    }
    const gapReason = spamReason ? null : (chatMeta?.intakeReason ?? null)
    // 스팸 의심 건은 추가 답·회사명을 저장하지 않는다
    const aiMeta: Prisma.InputJsonObject = {
      ...(args.input.consent ? {} : { consentBasis: 'member' }),
      ...(spamReason
        ? {}
        : {
            company: companyValue ?? null,
            answers: checked.answers,
            ...(followup.length ? { followup } : {}),
            ...(customerCategory ? { customerCategory } : {}),
            ...(chatMeta ? { chatId: chatMeta.chatId } : {}),
            ...(faqTurns.length ? { faqTurns: faqTurns.map(({ q, a }) => ({ q, a })) } : {}),
            ...(gapReason ? { intakeReason: gapReason } : {}),
            ...(overHourlyCap ? { aiSkipped: 'form_hourly_cap' } : {}),
          }),
    }

    const created = await tx.inquiryConversation.create({
      data: {
        spaceId: form.spaceId,
        formId: form.id,
        brandId: form.brandId,
        source: args.input.source === 'agent' ? null : (args.input.source ?? null),
        status,
        spamReason,
        ...(customerCategory && !spamReason ? { category: customerCategory } : {}),
        ...contact,
        ...(identity ? identityColumns(form.spaceId, identity, now) : {}),
        ipHash,
        userAgent,
        consentAt: now,
        ...(gapReason ? { knowledgeGapAt: now } : {}),
        // 스팸 의심·상한 초과분은 AI 대상이 아니다 — 재처리 cron 이 집지 않도록 DONE
        triageState: spamReason || overHourlyCap ? 'DONE' : 'PENDING',
        createdAt: now,
        messages: {
          create: {
            direction: 'INBOUND',
            channel: 'WEB_FORM',
            bodyText,
            bodySha256: crypto.createHash('sha256').update(bodyText, 'utf8').digest('hex'),
            aiMeta,
            createdAt: now,
          },
        },
      },
      select: { id: true, status: true },
    })
    const attachUpload =
      identity && attachmentsClientConfig(form.spaceId)
        ? await issueAttachGrant(tx, created.id, now)
        : undefined
    return {
      ok: true,
      conversationId: created.id,
      status: created.status,
      ...(attachUpload ? { attachUpload } : {}),
    }
  })
  // 커밋 뒤 집계 — 실패해도 접수 결과는 그대로
  if (result.ok && result.status !== 'SPAM_SUSPECTED') {
    try {
      await incrementChatStat({ formId: form.id, spaceId: form.spaceId, field: 'submitted', now })
    } catch (e) {
      console.error('[inquiry] submitted stat 증가 실패', e instanceof Error ? e.name : 'unknown')
    }
  }
  return result
}

/** 서버가 확인한 에이전트 제보 — 호출자가 잡은 한도 잠금과 같은 transaction에서 저장한다. */
export async function submitTrustedInquiry(
  tx: Prisma.TransactionClient,
  args: {
    formUuid: string
    expectedSpaceId: string
    name: string
    email: string
    body: string
    category?: string | null
    context: { account: string; accountId: string }
    requesterSpaceId: string
    now?: Date
  }
): Promise<SubmitResult> {
  const form = await tx.inquiryForm.findUnique({
    where: { uuid: args.formUuid },
    select: { id: true, spaceId: true, brandId: true, isActive: true },
  })
  if (!form?.isActive || form.spaceId !== args.expectedSpaceId) {
    return { ok: false, reason: 'NOT_FOUND' }
  }
  const instance = await tx.deckInstance.findUnique({
    where: { spaceId_deckAppId: { spaceId: form.spaceId, deckAppId: INQUIRY_DECK_ID } },
    select: { isActive: true },
  })
  // 덱이 꺼졌거나 소유자 전원이 탈퇴 신청한 공간은 접수하지 않는다
  if (!instance?.isActive || (await isSpaceOwnerWithdrawing(form.spaceId)))
    return { ok: false, reason: 'NOT_FOUND' }
  if (await assertDeckWritable(form.spaceId, INQUIRY_DECK_ID)) {
    return { ok: false, reason: 'WRITE_BLOCKED' }
  }
  if (!args.body.trim() || args.body.length > 5000) {
    return { ok: false, reason: 'INVALID', message: '문의 내용은 1~5000자로 입력해 주세요' }
  }
  const now = args.now ?? new Date()
  let category: string | null = null
  if (args.category) {
    const settings = await tx.inquirySettings.findUnique({
      where: { spaceId: form.spaceId },
      select: { categories: true },
    })
    if (
      Array.isArray(settings?.categories) &&
      settings.categories.some(
        (c) =>
          c &&
          typeof c === 'object' &&
          !Array.isArray(c) &&
          c.active === true &&
          c.key === args.category
      )
    )
      category = args.category
  }
  const context = encryptPii(
    JSON.stringify({
      uid: null,
      account: args.context.account,
      accountId: args.context.accountId,
      page: null,
    })
  )
  const created = await tx.inquiryConversation.create({
    data: {
      spaceId: form.spaceId,
      formId: form.id,
      brandId: form.brandId,
      source: 'agent',
      requesterSpaceId: args.requesterSpaceId,
      status: 'NEEDS_REPLY',
      triageState: 'PENDING',
      category,
      ...buildInquiryContact({ name: args.name, email: args.email }),
      identityVerifiedAt: now,
      customerContextEnc: context.encrypted,
      customerContextIv: context.iv,
      customerKeyHash: inquiryHmac(`${form.spaceId}:agent:${args.requesterSpaceId}`),
      ipHash: 'agent',
      consentAt: now,
      createdAt: now,
      messages: {
        create: {
          direction: 'INBOUND',
          channel: 'WEB_FORM',
          bodyText: args.body,
          bodySha256: crypto.createHash('sha256').update(args.body, 'utf8').digest('hex'),
          aiMeta: category ? { customerCategory: category } : {},
          createdAt: now,
        },
      },
    },
    select: { id: true, status: true },
  })
  return { ok: true, conversationId: created.id, status: created.status }
}
