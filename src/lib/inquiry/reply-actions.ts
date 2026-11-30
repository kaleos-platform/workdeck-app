/**
 * 문의 대화의 PENDING 답장 action 조회·거절 — 웹 조작(conversation-ops)과 초안 재생성(ai-triage)이 같이 쓴다.
 * 거절은 감사 기록·Slack 카드 동기화가 남는 결정 함수(decideAction → rejectAction)로만 한다(직접 상태 갱신 금지).
 */
import { prisma } from '@/lib/prisma'
import { decideAction } from '@/lib/agent/actions/decide'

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
export async function rejectPendingReplies(
  conversationId: string,
  userId: string
): Promise<boolean> {
  for (const id of await pendingReplyActionIds(conversationId)) {
    const res = await decideAction(userId, id, 'reject')
    if (res.outcome?.status !== 'REJECTED') return false
  }
  return true
}
