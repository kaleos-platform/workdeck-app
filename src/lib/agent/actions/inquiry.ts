import { z } from 'zod'
import type { ActionDefinition, ActionExecContext } from './types'
import { prisma } from '@/lib/prisma'
import { ToolUserError } from '@/lib/agent/tools/errors'
import { InquirySendPreRequestError, sendInquiryReply } from '@/lib/inquiry/gmail-send'
import { sendInquiryReplyViaWorkdeck } from '@/lib/inquiry/workdeck-send'
import { recordReplySent } from '@/lib/inquiry/reply-sent'
import { replyToHash, workdeckFromAddress } from '@/lib/inquiry/workdeck-config'
import {
  REPLY_WEB_REVIEW_MAX_CHARS,
  computeRequiresWebReview,
  missingInfoOf,
  sha256Hex,
} from '@/lib/inquiry/reply-rules'
import { inquiryThreadOf, maskEmail } from '@/lib/inquiry/notify'
import { decryptInquiryContact } from '@/lib/inquiry/pii'
import { getInquirySettings } from '@/lib/inquiry/categories'
import {
  loadReplyMailContext,
  replyMailContextHash,
  resolveReplySender,
} from '@/lib/inquiry/brand-setting'
import type { ReplyMailContext } from '@/lib/inquiry/reply-mail'
import { escapeMrkdwn } from '@/lib/slack/mrkdwn'

// 문의 답장 발송 — 항상 사람 승인(external), 본문·연락처는 params 에 넣지 않고 해시로만 묶는다.

export const inquiryReplyParams = z
  .object({
    conversationId: z.string().min(1),
    messageId: z.string().min(1),
    replyCycle: z.number().int().min(0),
    bodySha256: z.string().regex(/^[0-9a-f]{64}$/),
    recipientHash: z.string().min(1),
    requiresWebReview: z.boolean(),
    // 발신 메일함 — 생성 시 서버가 결정해 묶는다(없으면 null → 실행 시 요청 전 실패)
    // 단계 2 에서 만든 승인 요청엔 없다 — 없으면 null 로 보고 실행은 "발신 메일함 미연결"로 안전하게 실패한다
    mailboxId: z.string().min(1).nullable().optional(),
    // 메일 머리·하단(로고·연락처·링크·안내 문구) 컨텍스트 해시 — 없으면(구버전 승인) 텍스트만 보낸다
    mailSha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    // 워크덱 기본 발송 — via 가 있을 때만 Resend 경로. 회신 주소 해시·발신 주소를 따로 묶는다
    // (mailSha256 은 하단 연락처 표시 여부에 따라 이메일이 빠질 수 있어 Reply-To 를 보장하지 못한다)
    via: z.literal('workdeck').optional(),
    replyToSha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    fromAddress: z.string().min(1).max(320).optional(),
  })
  .strict()
  .superRefine((p, ctx) => {
    if (p.via === 'workdeck') {
      // 기본 발송은 메일 틀·회신 주소·발신 주소가 모두 묶여야 하고, Gmail 메일함과 함께 쓰지 않는다
      if (!p.mailSha256 || !p.replyToSha256 || !p.fromAddress || p.mailboxId)
        ctx.addIssue({
          code: 'custom',
          message: '워크덱 기본 발송 승인 요청 형식이 올바르지 않습니다',
        })
    } else if (p.replyToSha256 || p.fromAddress) {
      ctx.addIssue({ code: 'custom', message: 'via 없이 발송 주소를 묶을 수 없습니다' })
    }
  })
export type InquiryReplyParams = z.infer<typeof inquiryReplyParams>

const BLOCKED_STATUS = ['SPAM_SUSPECTED', 'REPLIED', 'RESOLVED_NO_REPLY']
const HOLD_WEB_ONLY = '보류 중인 문의는 웹에서 직접 보낼 때만 답장할 수 있습니다'

/**
 * 메시지·대화를 다시 읽어 params 와 대조한다. 어긋나면 throw(발송·생성 없음).
 * opts.actionId 는 execute 시점에만 있다 — 이때는 초안이 이 action 에 연결돼 있는지도 본다
 * (생성 시점엔 action 이 아직 없어 연결 전이다).
 * mailSha256 이 묶여 있으면 메일 컨텍스트를 다시 만들어 해시를 비교하고, 검증된 그 컨텍스트를 돌려준다
 * (발송은 다시 읽지 않고 이 값을 쓴다). 없으면 undefined.
 */
async function assertDraftMatches(
  spaceId: string,
  params: InquiryReplyParams,
  opts: { actionId?: string; source?: ActionExecContext['source'] } = {}
): Promise<ReplyMailContext | undefined> {
  const msg = await prisma.inquiryMessage.findFirst({
    where: {
      id: params.messageId,
      conversationId: params.conversationId,
      direction: 'OUTBOUND_DRAFT',
      conversation: { spaceId },
    },
    select: {
      bodyText: true,
      aiMeta: true,
      pendingActionId: true,
      conversation: {
        select: {
          status: true,
          rawPurgedAt: true,
          replyCycle: true,
          contactEmailHash: true,
          brandId: true,
        },
      },
    },
  })
  if (!msg) throw new ToolUserError('답장 초안을 찾을 수 없습니다')
  // 오래된 초안으로 발송되지 않게 — 이 메시지가 대화의 최신 초안이어야 한다
  const latest = await prisma.inquiryMessage.findFirst({
    where: { conversationId: params.conversationId, direction: 'OUTBOUND_DRAFT' },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  })
  if (latest?.id !== params.messageId)
    throw new ToolUserError('더 새로운 답장 초안이 있어 이 요청은 처리할 수 없습니다')
  if (opts.actionId && msg.pendingActionId !== opts.actionId)
    throw new ToolUserError('이 답장 초안에 연결된 승인 요청이 아닙니다')
  const conv = msg.conversation
  if (BLOCKED_STATUS.includes(conv.status))
    throw new ToolUserError('답장할 수 없는 문의 상태입니다')
  if (conv.rawPurgedAt) throw new ToolUserError('원문이 파기된 문의입니다')
  // 보류 중에는 웹에서 직접 보내는 요청만 실행한다(에이전트·시스템 제안은 막힌다)
  if (opts.actionId && conv.status === 'ON_HOLD' && opts.source !== 'WEB')
    throw new ToolUserError(HOLD_WEB_ONLY)
  if (conv.replyCycle !== params.replyCycle) throw new ToolUserError('응대 주기가 바뀌었습니다')
  if (sha256Hex(msg.bodyText) !== params.bodySha256)
    throw new ToolUserError('답장 본문이 승인 요청 이후 바뀌었습니다')
  if (!conv.contactEmailHash || conv.contactEmailHash !== params.recipientHash)
    throw new ToolUserError('수신자가 승인 요청 이후 바뀌었습니다')
  if (
    computeRequiresWebReview(msg.bodyText, missingInfoOf(msg.aiMeta)) !== params.requiresWebReview
  )
    throw new ToolUserError('웹 확인 판정이 일치하지 않습니다')
  // 발신 경로 — 생성 시점엔 서버가 결정한 값과 같아야 한다. Gmail 은 실행 시점에 params 값만 쓰며(대체 없음),
  // 메일함이 없어졌으면 발송 단계에서 요청 전 실패로 처리된다. 기본 발송은 실행 시점에도 설정이 그대로여야 한다.
  if (params.via === 'workdeck') {
    if (!workdeckFromAddress(spaceId)) throw new ToolUserError('워크덱 기본 발송을 쓸 수 없습니다')
    const sender = await resolveReplySender(spaceId, conv.brandId)
    if (sender.kind !== 'workdeck')
      throw new ToolUserError('발송 설정이 승인 요청 이후 바뀌었습니다. 다시 승인 요청해 주세요')
  } else if (!opts.actionId) {
    const sender = await resolveReplySender(spaceId, conv.brandId)
    const resolved = sender.kind === 'gmail' ? sender.mailboxId : null
    if (resolved !== (params.mailboxId ?? null))
      throw new ToolUserError('발신 메일함이 응대 설정과 일치하지 않습니다')
  }
  if (!params.mailSha256) return undefined
  const mail = await loadReplyMailContext(spaceId, conv.brandId)
  if (replyMailContextHash(mail) !== params.mailSha256)
    throw new ToolUserError(
      '메일 머리·하단 설정이 승인 요청 이후 바뀌었습니다. 다시 승인 요청해 주세요'
    )
  if (params.via === 'workdeck') {
    const email = mail.identity.contactEmail
    if (!email) throw new ToolUserError('회사·브랜드에 대표 이메일을 입력해 주세요')
    if (
      replyToHash(email) !== params.replyToSha256 ||
      workdeckFromAddress(spaceId) !== params.fromAddress
    )
      throw new ToolUserError('발송 설정이 승인 요청 이후 바뀌었습니다. 다시 승인 요청해 주세요')
  }
  return mail
}

// ── Slack 승인 알림 본문 ─────────────────────────────────────────────

const SECTION_RAW_CHUNK = 700 // 이스케이프로 최대 4배(&lt;)까지 늘어나도 section text 3000자 안
const SUMMARY_MAX = 500
const WARNING_MAX = 200
const WARNINGS_SHOWN = 10

const cut = (text: string, max: number) => {
  const chars = Array.from(text)
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : text
}
const section = (text: string) => ({ type: 'section', text: { type: 'mrkdwn', text } })

/** 서버가 메시지·대화를 다시 읽어 만든다 — 분류·요약·수신자 마스킹·초안 전문·경고. 못 만들면 null(기본 파라미터 블록). */
async function inquirySlackDetail(
  params: InquiryReplyParams,
  ctx: { spaceId: string }
): Promise<unknown[] | null> {
  const msg = await prisma.inquiryMessage.findFirst({
    where: {
      id: params.messageId,
      conversationId: params.conversationId,
      direction: 'OUTBOUND_DRAFT',
      conversation: { spaceId: ctx.spaceId },
    },
    select: {
      bodyText: true,
      aiMeta: true,
      conversation: {
        select: {
          rawPurgedAt: true,
          source: true,
          category: true,
          summary: true,
          contactNameEnc: true,
          contactNameIv: true,
          contactEmailEnc: true,
          contactEmailIv: true,
          contactPhoneEnc: true,
          contactPhoneIv: true,
          brandId: true,
          form: { select: { name: true } },
          brand: { select: { name: true } },
        },
      },
    },
  })
  if (!msg) return null
  const conv = msg.conversation
  if (conv.rawPurgedAt) return null // 파기된 문의는 상세 블록을 다시 만들지 않는다
  const { categories } = await getInquirySettings(ctx.spaceId)
  const categoryLabel = categories.find((c) => c.key === conv.category)?.label ?? '미분류'
  const brandName = conv.brand?.name ?? '공통'
  const priorCount = Array.isArray((msg.aiMeta as { priorRefs?: unknown } | null)?.priorRefs)
    ? ((msg.aiMeta as { priorRefs: unknown[] }).priorRefs.length as number)
    : 0
  const warnings = missingInfoOf(msg.aiMeta)

  const blocks: unknown[] = [
    {
      type: 'section',
      fields: [
        { type: 'mrkdwn', text: `*폼*\n${escapeMrkdwn(cut(conv.form.name, 100))}` },
        { type: 'mrkdwn', text: `*브랜드*\n${escapeMrkdwn(cut(brandName, 100))}` },
        { type: 'mrkdwn', text: `*출처*\n${escapeMrkdwn(cut(conv.source ?? '-', 100))}` },
        { type: 'mrkdwn', text: `*분류*\n${escapeMrkdwn(categoryLabel)}` },
      ],
    },
  ]
  if (conv.summary) blocks.push(section(`*요약*\n${escapeMrkdwn(cut(conv.summary, SUMMARY_MAX))}`))
  const email = decryptInquiryContact(conv).email
  // 발신 메일함 — params 에 묶인 값 그대로(없거나 삭제됐으면 미연결)
  const mailbox = params.mailboxId
    ? await prisma.inquiryMailbox.findFirst({
        where: { id: params.mailboxId, spaceId: ctx.spaceId },
        select: { emailAddress: true, sendAsAddress: true },
      })
    : null
  let senderLine = mailbox
    ? `${escapeMrkdwn(mailbox.sendAsAddress ? `${mailbox.sendAsAddress} (${mailbox.emailAddress} 계정)` : mailbox.emailAddress)} 에서 발송`
    : '발신 메일함 미연결'
  if (params.via === 'workdeck') {
    // 표시값은 params 에 묶인 값에서 — 회신 주소는 해시만 묶여 있어 현재 값이 그 해시와 같을 때만 보여 준다
    const replyTo = (await loadReplyMailContext(ctx.spaceId, conv.brandId)).identity.contactEmail
    const bound = replyTo && replyToHash(replyTo) === params.replyToSha256 ? replyTo : null
    senderLine = `발송: 워크덱 기본 발송 · 보낸 사람 ${escapeMrkdwn(params.fromAddress ?? '-')} · 회신 ${
      bound ? escapeMrkdwn(bound) : '(승인 이후 바뀜 — 다시 승인 요청 필요)'
    }`
  }
  blocks.push(
    section(
      // 마스킹 주소의 *** 가 굵게(*…*) 구문을 깨므로 이 줄은 굵게 하지 않는다
      `${escapeMrkdwn(brandName)} · ${escapeMrkdwn(maskEmail(email))} 에게 발송\n${senderLine}` +
        (priorCount > 0 ? `\n이전 문의 ${priorCount}건 참고` : '')
    )
  )
  if (warnings.length > 0) {
    const lines = warnings
      .slice(0, WARNINGS_SHOWN)
      .map((w) => `• ${escapeMrkdwn(cut(w, WARNING_MAX))}`)
    if (warnings.length > WARNINGS_SHOWN) lines.push(`_…외 ${warnings.length - WARNINGS_SHOWN}건_`)
    blocks.push(section(`:warning: *확인이 필요한 내용*\n${lines.join('\n')}`))
  }

  // 초안 전문 — 길면 앞부분만(이 경우 requiresWebReview 라 웹에서 전문을 확인해야 발송된다)
  const draftChars = Array.from(msg.bodyText)
  const tooLong = draftChars.length > REPLY_WEB_REVIEW_MAX_CHARS
  const shown = tooLong ? draftChars.slice(0, REPLY_WEB_REVIEW_MAX_CHARS) : draftChars
  blocks.push(section('*발송될 답장 초안*'))
  for (let i = 0; i < shown.length; i += SECTION_RAW_CHUNK) {
    blocks.push(section(escapeMrkdwn(shown.slice(i, i + SECTION_RAW_CHUNK).join(''))))
  }
  if (tooLong) blocks.push(section('_…이하 생략 — 전문은 웹에서 확인_'))
  else if (params.requiresWebReview)
    blocks.push(section('_발송은 웹에서 전문을 확인한 뒤에만 가능합니다_'))
  return blocks
}

async function executeReply(ctx: ActionExecContext, params: InquiryReplyParams) {
  const actionId = ctx.actionId
  if (!actionId) throw new Error('actionId 없음')
  // ① 메시지 다시 읽어 해시·수신자·웹 확인 판정 대조 — 다르면 발송 없음
  const mail = await assertDraftMatches(ctx.spaceId, params, { actionId, source: ctx.source })

  // ② 대화 단위 발송 게이트 — 같은 응대 주기에 한 action 만 통과
  const now = new Date()
  const gate = await prisma.inquiryConversation.updateMany({
    where: {
      id: params.conversationId,
      spaceId: ctx.spaceId,
      replyCycle: params.replyCycle,
      rawPurgedAt: null,
      // 완료 처리(resolve)와 상호 배제 — resolve 는 sendState IDLE 조건, 여기는 답장 가능 상태 조건
      // 보류(ON_HOLD)는 웹에서 직접 보낸 요청만 통과 — 에이전트·시스템 제안은 막는다
      status: {
        in:
          ctx.source === 'WEB'
            ? ['NEEDS_REPLY', 'DRAFT_READY', 'ON_HOLD']
            : ['NEEDS_REPLY', 'DRAFT_READY'],
      },
      sendState: 'IDLE',
      sendLockActionId: null,
    },
    data: { sendState: 'SENDING', sendLockActionId: actionId, sendAttemptAt: now },
  })
  if (gate.count !== 1) throw new Error('이미 발송 중이거나 응대 주기가 바뀌었습니다')

  try {
    // ③ 발송 — 메일함은 params 에 묶인 값만 쓴다(대체 없음). via=workdeck 만 Resend 경로
    const sent =
      params.via === 'workdeck' && mail && params.fromAddress
        ? await sendInquiryReplyViaWorkdeck({
            spaceId: ctx.spaceId,
            conversationId: params.conversationId,
            messageId: params.messageId,
            actionId,
            fromAddress: params.fromAddress,
            bodySha256: params.bodySha256,
            mail,
          })
        : await sendInquiryReply({
            spaceId: ctx.spaceId,
            conversationId: params.conversationId,
            messageId: params.messageId,
            actionId,
            mailboxId: params.mailboxId ?? null,
            bodySha256: params.bodySha256,
            ...(mail ? { mail } : {}),
          })
    // 성공 기록 — 한 트랜잭션에서 대화 조건부 갱신이 1건일 때만 메시지를 OUTBOUND_SENT 로 바꾼다
    await recordReplySent({
      spaceId: ctx.spaceId,
      conversationId: params.conversationId,
      messageId: params.messageId,
      actionId,
      replyCycle: params.replyCycle,
      sentMessageId: sent.sentMessageId,
      ...(mail ? { mail } : {}),
      ...(params.via ? { via: params.via } : {}),
    })
    return { conversationId: params.conversationId, messageId: params.messageId }
  } catch (err) {
    if (err instanceof InquirySendPreRequestError) {
      // 요청 전 확정 실패 — 게이트만 되돌린다(대화 status 유지)
      await prisma.inquiryConversation.updateMany({
        where: { id: params.conversationId, spaceId: ctx.spaceId, sendLockActionId: actionId },
        data: { sendState: 'IDLE', sendLockActionId: null },
      })
    } else {
      // 결과 불명 — 락을 유지하고 UNKNOWN 으로 표시(자동 재발송 금지)
      await prisma.inquiryConversation
        .updateMany({
          where: { id: params.conversationId, spaceId: ctx.spaceId, sendLockActionId: actionId },
          data: { sendState: 'UNKNOWN' },
        })
        .catch(() => undefined)
    }
    throw err
  }
}

const inquiryReplySend: ActionDefinition<InquiryReplyParams> = {
  actionType: 'inquiry.reply.send',
  deckKey: 'inquiry',
  title: '문의 답장 발송',
  paramsSchema: inquiryReplyParams,
  requiredRole: 'MEMBER',
  scope: 'inquiry:write',
  external: true,
  retryableAfterFailure: false,
  slackChannelKind: 'inquiry',
  reviewUrl: (p) => `/d/inquiry/c/${p.conversationId}`,
  requiresWebReview: (p) => p.requiresWebReview,
  slackDetailBlocks: inquirySlackDetail,
  slackThread: (p, ctx) => inquiryThreadOf(p.conversationId, ctx.spaceId),
  validateCreate: async (ctx, params) => {
    await assertDraftMatches(ctx.spaceId, params)
  },
  lockCreate: async (tx, ctx, params, meta) => {
    // 대화 행을 잠가 validateCreate 이후의 보류·재오픈이 이 INSERT 와 엇갈리지 않게 한다
    const rows = await tx.$queryRaw<{ status: string; replyCycle: number }[]>`
      SELECT status, "replyCycle" FROM "InquiryConversation"
      WHERE id = ${params.conversationId} AND "spaceId" = ${ctx.spaceId} FOR UPDATE`
    const cur = rows[0]
    if (!cur) throw new ToolUserError('문의를 찾을 수 없습니다')
    if (cur.replyCycle !== params.replyCycle) throw new ToolUserError('응대 주기가 바뀌었습니다')
    if (BLOCKED_STATUS.includes(cur.status))
      throw new ToolUserError('답장할 수 없는 문의 상태입니다')
    // 보류 중에는 웹에서 전문을 확인하고 바로 승인하는 경로(sendWebReply)만 만든다
    if (cur.status === 'ON_HOLD' && !(ctx.source === 'WEB' && meta.skipNotify))
      throw new ToolUserError(HOLD_WEB_ONLY)
  },
  execute: executeReply,
}

export const inquiryActions: ActionDefinition[] = [inquiryReplySend as unknown as ActionDefinition]
