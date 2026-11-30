import { z } from 'zod'
import type { ActionDefinition, ActionExecContext } from './types'
import { prisma } from '@/lib/prisma'
import { ToolUserError } from '@/lib/agent/tools/errors'
import { InquirySendPreRequestError, sendInquiryReply } from '@/lib/inquiry/gmail-send'
import { computeRequiresWebReview, missingInfoOf, sha256Hex } from '@/lib/inquiry/reply-rules'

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

/** 메시지·대화를 다시 읽어 params 와 대조한다. 어긋나면 throw(발송·생성 없음). */
async function assertDraftMatches(spaceId: string, params: InquiryReplyParams) {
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
      conversation: {
        select: { status: true, rawPurgedAt: true, replyCycle: true, contactEmailHash: true },
      },
    },
  })
  if (!msg) throw new ToolUserError('답장 초안을 찾을 수 없습니다')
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

async function executeReply(ctx: ActionExecContext, params: InquiryReplyParams) {
  const actionId = ctx.actionId
  if (!actionId) throw new Error('actionId 없음')
  // ① 메시지 다시 읽어 해시·수신자·웹 확인 판정 대조 — 다르면 발송 없음
  await assertDraftMatches(ctx.spaceId, params)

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
  validateCreate: (ctx, params) => assertDraftMatches(ctx.spaceId, params),
  execute: executeReply,
}

export const inquiryActions: ActionDefinition[] = [inquiryReplySend as unknown as ActionDefinition]
