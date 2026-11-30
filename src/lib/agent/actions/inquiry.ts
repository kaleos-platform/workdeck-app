import { z } from 'zod'
import type { ActionDefinition, ActionExecContext } from './types'
import { prisma } from '@/lib/prisma'
import { ToolUserError } from '@/lib/agent/tools/errors'
import { InquirySendPreRequestError, sendInquiryReply } from '@/lib/inquiry/gmail-send'
import {
  REPLY_WEB_REVIEW_MAX_CHARS,
  computeRequiresWebReview,
  missingInfoOf,
  sha256Hex,
} from '@/lib/inquiry/reply-rules'
import { maskEmail } from '@/lib/inquiry/notify'
import { decryptInquiryContact } from '@/lib/inquiry/pii'
import { getInquirySettings } from '@/lib/inquiry/categories'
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
  })
  .strict()
export type InquiryReplyParams = z.infer<typeof inquiryReplyParams>

const BLOCKED_STATUS = ['SPAM_SUSPECTED', 'REPLIED', 'RESOLVED_NO_REPLY']

/**
 * 메시지·대화를 다시 읽어 params 와 대조한다. 어긋나면 throw(발송·생성 없음).
 * opts.actionId 는 execute 시점에만 있다 — 이때는 초안이 이 action 에 연결돼 있는지도 본다
 * (생성 시점엔 action 이 아직 없어 연결 전이다).
 */
async function assertDraftMatches(
  spaceId: string,
  params: InquiryReplyParams,
  opts: { actionId?: string } = {}
) {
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
        select: { status: true, rawPurgedAt: true, replyCycle: true, contactEmailHash: true },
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
  if (conv.replyCycle !== params.replyCycle) throw new ToolUserError('응대 주기가 바뀌었습니다')
  if (sha256Hex(msg.bodyText) !== params.bodySha256)
    throw new ToolUserError('답장 본문이 승인 요청 이후 바뀌었습니다')
  if (!conv.contactEmailHash || conv.contactEmailHash !== params.recipientHash)
    throw new ToolUserError('수신자가 승인 요청 이후 바뀌었습니다')
  if (
    computeRequiresWebReview(msg.bodyText, missingInfoOf(msg.aiMeta)) !== params.requiresWebReview
  )
    throw new ToolUserError('웹 확인 판정이 일치하지 않습니다')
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
          source: true,
          category: true,
          summary: true,
          contactNameEnc: true,
          contactNameIv: true,
          contactEmailEnc: true,
          contactEmailIv: true,
          contactPhoneEnc: true,
          contactPhoneIv: true,
          form: { select: { name: true } },
          brand: { select: { name: true } },
        },
      },
    },
  })
  if (!msg) return null
  const conv = msg.conversation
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
  blocks.push(
    section(
      `*${escapeMrkdwn(brandName)} · ${escapeMrkdwn(maskEmail(email))} 에게 발송*` +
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
  await assertDraftMatches(ctx.spaceId, params, { actionId })

  // ② 대화 단위 발송 게이트 — 같은 응대 주기에 한 action 만 통과
  const now = new Date()
  const gate = await prisma.inquiryConversation.updateMany({
    where: {
      id: params.conversationId,
      spaceId: ctx.spaceId,
      replyCycle: params.replyCycle,
      // 완료 처리(resolve)와 상호 배제 — resolve 는 sendState IDLE 조건, 여기는 답장 가능 상태 조건
      status: { in: ['NEEDS_REPLY', 'DRAFT_READY'] },
      sendState: 'IDLE',
      sendLockActionId: null,
    },
    data: { sendState: 'SENDING', sendLockActionId: actionId, sendAttemptAt: now },
  })
  if (gate.count !== 1) throw new Error('이미 발송 중이거나 응대 주기가 바뀌었습니다')

  try {
    // ③ 발송 — 단계 2는 스텁(항상 요청 전 실패)
    const sent = await sendInquiryReply({
      spaceId: ctx.spaceId,
      conversationId: params.conversationId,
      messageId: params.messageId,
      actionId,
    })
    // 성공 경로 — 한 트랜잭션으로 전환
    const done = new Date()
    await prisma.$transaction([
      prisma.inquiryMessage.update({
        where: { id: params.messageId },
        data: { direction: 'OUTBOUND_SENT', sentMessageId: sent.sentMessageId },
      }),
      prisma.inquiryConversation.updateMany({
        where: { id: params.conversationId, spaceId: ctx.spaceId, sendLockActionId: actionId },
        data: {
          sendState: 'SENT',
          status: 'REPLIED',
          repliedAt: done,
          lastHandledAt: done,
        },
      }),
    ])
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
  validateCreate: (ctx, params) => assertDraftMatches(ctx.spaceId, params),
  execute: executeReply,
}

export const inquiryActions: ActionDefinition[] = [inquiryReplySend as unknown as ActionDefinition]
