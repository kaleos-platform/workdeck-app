/**
 * 문의 대화 조작(웹) — 분류 변경·스팸 해제·답장 없이 완료·다시 열기·웹 수정 발송.
 * 모든 함수는 spaceId 소유를 where 로 강제한다. 이 대화의 PENDING 답장 action 은 감사 기록이 남는
 * 기존 결정 함수(decideAction → rejectAction)로만 거절한다(직접 상태 갱신 금지).
 */
import { prisma } from '@/lib/prisma'
import { decideAction } from '@/lib/agent/actions/decide'
import { ToolUserError } from '@/lib/agent/tools/errors'
import { findUnsupportedFigures } from '@/lib/inquiry/ai-triage'
import { loadBrandSetting } from '@/lib/inquiry/brand-setting'
import { getInquirySettings } from '@/lib/inquiry/categories'
import { proposeInquiryReply } from '@/lib/inquiry/reply'
import { sha256Hex } from '@/lib/inquiry/reply-rules'

export type OpResult<T = object> =
  | ({ ok: true } & T)
  | { ok: false; status: number; message: string }
const fail = (status: number, message: string): { ok: false; status: number; message: string } => ({
  ok: false,
  status,
  message,
})

export const SLACK_ALREADY_APPROVED =
  'Slack에서 이미 승인되었거나 처리 중이라 수정 발송할 수 없습니다'

/** 이 대화 답장 초안에 연결된 PENDING action id (만료 전·후 무관, 상태만 PENDING) */
export async function pendingReplyActionIds(conversationId: string): Promise<string[]> {
  const drafts = await prisma.inquiryMessage.findMany({
    where: { conversationId, direction: 'OUTBOUND_DRAFT', pendingActionId: { not: null } },
    select: { pendingActionId: true },
  })
  const ids = drafts.map((d) => d.pendingActionId!).filter(Boolean)
  if (!ids.length) return []
  const rows = await prisma.agentPendingAction.findMany({
    where: { id: { in: ids }, status: 'PENDING' },
    select: { id: true },
  })
  return rows.map((r) => r.id)
}

/** PENDING 답장 action 전부 거절. 하나라도 거절 못 하면(이미 승인·실행 중) false */
async function rejectPendingReplies(conversationId: string, userId: string): Promise<boolean> {
  for (const id of await pendingReplyActionIds(conversationId)) {
    const res = await decideAction(userId, id, 'reject')
    if (res.outcome?.status !== 'REJECTED') return false
  }
  return true
}

export async function setCategory(
  spaceId: string,
  id: string,
  category: string
): Promise<OpResult> {
  const { categories } = await getInquirySettings(spaceId)
  if (!categories.some((c) => c.active && c.key === category)) {
    return fail(400, '사용할 수 없는 분류입니다')
  }
  const r = await prisma.inquiryConversation.updateMany({
    where: { id, spaceId },
    data: { category },
  })
  return r.count === 1 ? { ok: true } : fail(404, '문의를 찾을 수 없습니다')
}

/** 스팸 의심 해제 → 정상 접수로 돌리고 분석 대기 상태로 되돌린다(호출자가 after(triage) 실행) */
export async function releaseSpam(spaceId: string, id: string): Promise<OpResult> {
  const r = await prisma.inquiryConversation.updateMany({
    where: { id, spaceId, status: 'SPAM_SUSPECTED', rawPurgedAt: null },
    data: { status: 'NEEDS_REPLY', triageState: 'PENDING', triageAttempts: 0 },
  })
  return r.count === 1 ? { ok: true } : fail(409, '스팸 의심 상태의 문의가 아닙니다')
}

export async function resolveWithoutReply(
  spaceId: string,
  id: string,
  userId: string,
  note: string
): Promise<OpResult> {
  const conv = await prisma.inquiryConversation.findFirst({
    where: { id, spaceId },
    select: { status: true, sendState: true },
  })
  if (!conv) return fail(404, '문의를 찾을 수 없습니다')
  if (conv.sendState !== 'IDLE')
    return fail(409, '답장 발송 중이거나 결과 확인이 필요한 문의입니다')
  if (!['NEEDS_REPLY', 'DRAFT_READY'].includes(conv.status)) {
    return fail(409, '완료 처리할 수 없는 상태입니다')
  }
  // 진행 중인 승인 요청을 먼저 닫는다 — 이미 승인·실행 중이면 완료 처리를 중단
  if (!(await rejectPendingReplies(id, userId))) return fail(409, SLACK_ALREADY_APPROVED)
  const r = await prisma.inquiryConversation.updateMany({
    where: { id, spaceId, status: { in: ['NEEDS_REPLY', 'DRAFT_READY'] }, sendState: 'IDLE' },
    data: { status: 'RESOLVED_NO_REPLY', resolvedNote: note, lastHandledAt: new Date() },
  })
  return r.count === 1 ? { ok: true } : fail(409, '문의 상태가 바뀌었습니다. 새로고침해 주세요')
}

/** 다시 열기 — 응대 주기 +1·게이트 초기화를 조건부 updateMany 한 번(원자)으로 하고, 이전 주기 PENDING 은 거절 */
export async function reopenConversation(
  spaceId: string,
  id: string,
  userId: string
): Promise<OpResult> {
  const r = await prisma.inquiryConversation.updateMany({
    where: {
      id,
      spaceId,
      status: { in: ['REPLIED', 'RESOLVED_NO_REPLY'] },
      // SENDING·UNKNOWN 은 결과 확인(복구)이 먼저다
      sendState: { in: ['IDLE', 'SENT'] },
    },
    data: {
      replyCycle: { increment: 1 },
      sendState: 'IDLE',
      sendLockActionId: null,
      status: 'NEEDS_REPLY',
    },
  })
  if (r.count !== 1) return fail(409, '다시 열 수 없는 상태입니다')
  // 이전 주기 action 이 거절되지 않아도 replyCycle 불일치로 실행이 막힌다(assertDraftMatches·게이트)
  await rejectPendingReplies(id, userId)
  return { ok: true }
}

/**
 * 웹 수정 발송(supersede).
 * ponytail: ①거절 ②메시지 저장 ③action 생성 ④승인 실행은 createPendingAction·decideAction 이 각자 트랜잭션을 가져
 * 한 트랜잭션으로 묶을 수 없다. ①이 실패하면 ②부터 하지 않는 것만 보장하며, ②~③ 사이 실패 시 초안만 남고
 * action 이 없는 상태가 될 수 있다(문의함의 "초안 다시 만들기"·다시 보내기로 복구, 중복 발송은 대화 게이트가 막는다).
 */
export async function sendWebReply(
  spaceId: string,
  id: string,
  userId: string,
  body: string
): Promise<OpResult<{ outcome: 'SENT' | 'FAILED'; message: string | null; actionId: string }>> {
  const conv = await prisma.inquiryConversation.findFirst({
    where: { id, spaceId },
    select: { status: true, sendState: true, brandId: true, rawPurgedAt: true },
  })
  if (!conv) return fail(404, '문의를 찾을 수 없습니다')
  if (['REPLIED', 'RESOLVED_NO_REPLY', 'SPAM_SUSPECTED'].includes(conv.status)) {
    return fail(409, '답장할 수 없는 문의 상태입니다')
  }
  if (conv.sendState !== 'IDLE')
    return fail(409, '이미 발송 중이거나 결과 확인이 필요한 문의입니다')
  if (conv.rawPurgedAt) return fail(409, '원문이 파기된 문의입니다')

  // ① 기존 PENDING action 거절 — 실패(이미 승인·실행 중)면 아무것도 만들지 않고 중단
  if (!(await rejectPendingReplies(id, userId))) return fail(409, SLACK_ALREADY_APPROVED)

  // ② 새 초안 메시지(본문 그대로) — 수치 대조는 응대 지식 기준
  const knowledge = (await loadBrandSetting(spaceId, conv.brandId))?.knowledgeMd ?? ''
  const message = await prisma.$transaction(async (tx) => {
    await tx.inquiryConversation.updateMany({
      where: { id, status: 'NEEDS_REPLY' },
      data: { status: 'DRAFT_READY' },
    })
    return tx.inquiryMessage.create({
      data: {
        conversationId: id,
        direction: 'OUTBOUND_DRAFT',
        channel: 'EMAIL',
        bodyText: body,
        bodySha256: sha256Hex(body),
        aiMeta: { source: 'web', missingInfo: findUnsupportedFigures(body, knowledge) },
        createdBy: userId,
      },
      select: { id: true },
    })
  })

  // ③ 새 승인 action
  let actionId: string
  try {
    const proposed = await proposeInquiryReply({
      spaceId,
      conversationId: id,
      messageId: message.id,
      actor: { type: 'user', id: userId },
      source: 'WEB',
      requesterUserId: userId,
    })
    actionId = proposed.actionId
  } catch (err) {
    if (err instanceof ToolUserError) return fail(400, err.message)
    throw err
  }

  // ④ 같은 사용자가 전문을 확인한 웹 승인으로 실행 — 실제 발송은 대화 게이트를 다시 통과한다
  const res = await decideAction(userId, actionId, 'approve', { webReviewed: true })
  const out = res.outcome
  if (!out) return fail(res.status, res.error ?? '승인하지 못했습니다')
  if (out.status === 'EXECUTED') return { ok: true, outcome: 'SENT', message: null, actionId }
  if (out.status === 'FAILED') {
    return { ok: true, outcome: 'FAILED', message: out.error, actionId }
  }
  return fail(res.status, 'message' in out ? out.message : '승인하지 못했습니다')
}
