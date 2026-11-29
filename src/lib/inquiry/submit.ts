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
import crypto from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { assertDeckWritable } from '@/lib/billing/entitlement'
import { hashIp } from '@/lib/sc/utm'
import { buildInquiryContact } from '@/lib/inquiry/pii'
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
import type { InquiryConversationStatus, Prisma } from '@/generated/prisma/client'

export const INQUIRY_DECK_ID = 'inquiry'
const SPAM_BODY_MAX = 1000
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

export type SubmitResult =
  | { ok: true; conversationId: string; status: InquiryConversationStatus }
  | { ok: false; reason: 'NOT_FOUND' | 'WRITE_BLOCKED' | 'RATE_LIMITED' | 'DAILY_CAP' }
  | { ok: false; reason: 'INVALID'; message: string }

/** 신뢰 가능한 클라이언트 IP 해시. 헤더가 없으면 'unknown' 한 버킷 */
export function inquiryIpHash(headers: Pick<Headers, 'get'>): string {
  const ip =
    headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim() ||
    headers.get('x-real-ip')?.trim() ||
    ''
  return ip ? hashIp(ip) : 'unknown'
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
    const v = given[q.id]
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
    select: { id: true, spaceId: true, brandId: true, isActive: true, fields: true },
  })
  if (!form || !form.isActive) return { ok: false, reason: 'NOT_FOUND' }

  const parsedFields = inquiryFormFieldsSchema.safeParse(form.fields)
  if (!parsedFields.success) return { ok: false, reason: 'NOT_FOUND' }
  const checked = checkAnswers(parsedFields.data, args.input)
  if (!checked.ok) return { ok: false, reason: 'INVALID', message: checked.message }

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
  const contact = buildInquiryContact({
    name: args.input.name,
    email: args.input.email,
    phone: args.input.phone,
  })
  const userAgent = args.headers.get('user-agent')?.slice(0, 300) || null

  return prisma.$transaction(async (tx): Promise<SubmitResult> => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${`inquiry-submit:${form.id}:${ipHash}`}))`

    const recent = (
      await tx.inquiryConversation.findMany({
        where: { formId: form.id, ipHash, createdAt: { gte: new Date(nowMs - HOUR_MS) } },
        select: { createdAt: true },
      })
    ).map((r) => r.createdAt)
    if (ipLimitExceeded(recent, nowMs)) return { ok: false, reason: 'RATE_LIMITED' }

    const formDay = await tx.inquiryConversation.count({
      where: { formId: form.id, createdAt: { gte: new Date(nowMs - DAY_MS) } },
    })
    if (formDay >= FORM_DAILY_CAP) return { ok: false, reason: 'DAILY_CAP' }

    const spamReason: SpamReason | null =
      signalReason ?? (isConsecutiveSubmit(recent, nowMs) ? 'consecutive' : null)

    let overHourlyCap = false
    if (!spamReason) {
      const formHour = await tx.inquiryConversation.count({
        where: { formId: form.id, createdAt: { gte: new Date(nowMs - HOUR_MS) } },
      })
      overHourlyCap = formHour >= FORM_HOURLY_CAP
    }

    const bodyText = spamReason ? args.input.body.slice(0, SPAM_BODY_MAX) : args.input.body
    const status: InquiryConversationStatus = spamReason ? 'SPAM_SUSPECTED' : 'NEEDS_REPLY'
    const aiMeta: Prisma.InputJsonObject = {
      company: args.input.company ?? null,
      answers: checked.answers,
      ...(overHourlyCap ? { aiSkipped: 'form_hourly_cap' } : {}),
    }

    const created = await tx.inquiryConversation.create({
      data: {
        spaceId: form.spaceId,
        formId: form.id,
        brandId: form.brandId,
        source: args.input.source ?? null,
        status,
        spamReason,
        ...contact,
        ipHash,
        userAgent,
        consentAt: now,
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
    return { ok: true, conversationId: created.id, status: created.status }
  })
}
