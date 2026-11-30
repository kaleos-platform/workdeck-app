/**
 * 문의 재처리 cron 본체 — 분석 재시도·발송 중 정체 정리·Slack 알림 재시도·초안 만료 정리.
 * 반환은 처리 건수만(개인정보 없음).
 */
import { prisma } from '@/lib/prisma'
import { notifyPendingAction } from '@/lib/slack/notify-pending-action'
import { triageConversation, TRIAGE_MAX_ATTEMPTS } from '@/lib/inquiry/ai-triage'
import { isNotifyEligible, postInquiryNoDraft, NOTIFY_MAX_ATTEMPTS } from '@/lib/inquiry/notify'

const MIN = 60 * 1000
const BATCH = 10

const latestDraft = {
  where: { direction: 'OUTBOUND_DRAFT' as const, pendingActionId: { not: null } },
  orderBy: { createdAt: 'desc' as const },
  take: 1,
  select: { pendingActionId: true },
}

export async function runInquiryTriageSweep(now = new Date()) {
  const t = now.getTime()

  // 1) 3회 시도하고도 PENDING 인 건은 실패 처리
  const failed = await prisma.inquiryConversation.updateMany({
    where: { triageState: 'PENDING', triageAttempts: { gte: TRIAGE_MAX_ATTEMPTS } },
    data: { triageState: 'FAILED' },
  })

  // 2) 분석 재시도(제출 직후 after 가 처리 중일 수 있어 2분 뒤부터)
  const pending = await prisma.inquiryConversation.findMany({
    where: {
      triageState: 'PENDING',
      triageAttempts: { lt: TRIAGE_MAX_ATTEMPTS },
      createdAt: { lt: new Date(t - 2 * MIN) },
    },
    orderBy: { createdAt: 'asc' },
    take: BATCH,
    select: { id: true },
  })
  await Promise.all(pending.map((c) => triageConversation(c.id)))

  // 3) 발송 중 5분 넘게 정체 → UNKNOWN (자동 재발송 없음)
  const stuck = await prisma.inquiryConversation.updateMany({
    where: { sendState: 'SENDING', sendAttemptAt: { lt: new Date(t - 5 * MIN) } },
    data: { sendState: 'UNKNOWN' },
  })

  // 4) Slack 재시도 — 분석 직후 진행 중인 게시와 겹치지 않게 5분 지난 건만
  const toNotify = await prisma.inquiryConversation.findMany({
    where: {
      // FAILED 도 포함 — 분석에 실패해도 문의가 조용히 묻히면 안 된다(초안이 없으니 초안 없는 알림)
      triageState: { in: ['DONE', 'FAILED'] },
      notifiedAt: null,
      notifyAttempts: { lt: NOTIFY_MAX_ATTEMPTS },
      status: { not: 'SPAM_SUSPECTED' },
      createdAt: { lt: new Date(t - 5 * MIN) },
    },
    orderBy: { createdAt: 'asc' },
    take: BATCH,
    select: {
      id: true,
      status: true,
      notifyAttempts: true,
      messages: { where: { direction: 'INBOUND' }, take: 1, select: { aiMeta: true } },
    },
  })
  let notified = 0
  for (const conv of toNotify) {
    if (!isNotifyEligible(conv, conv.messages[0]?.aiMeta)) continue
    const draft = (
      await prisma.inquiryMessage.findMany({
        where: { conversationId: conv.id, ...latestDraft.where },
        orderBy: latestDraft.orderBy,
        take: 1,
        select: latestDraft.select,
      })
    )[0]
    const action = draft?.pendingActionId
      ? await prisma.agentPendingAction.findUnique({
          where: { id: draft.pendingActionId },
          select: { id: true, status: true, slackChannelId: true, slackMessageTs: true },
        })
      : null
    if (!action) {
      if ((await postInquiryNoDraft(conv.id)).ok) notified++
      continue
    }
    // 시도권 선점 — 어떤 경로든 횟수가 늘어 무한 재시도가 되지 않는다
    const claim = await prisma.inquiryConversation.updateMany({
      where: { id: conv.id, notifyAttempts: conv.notifyAttempts, notifiedAt: null },
      data: { notifyAttempts: conv.notifyAttempts + 1 },
    })
    if (claim.count !== 1 || action.status !== 'PENDING') continue
    if (action.slackMessageTs) {
      await prisma.inquiryConversation.update({
        where: { id: conv.id },
        data: { notifiedAt: now, slackChannelId: action.slackChannelId },
      })
      notified++
      continue
    }
    const res = await notifyPendingAction(action.id)
    if (res.ok) {
      await prisma.inquiryConversation.update({
        where: { id: conv.id },
        data: { notifiedAt: now, slackChannelId: res.channelId },
      })
      notified++
    }
  }

  // 5) 초안 action 이 만료·거절·실패로 끝난 DRAFT_READY → NEEDS_REPLY
  const drafts = await prisma.inquiryConversation.findMany({
    where: { status: 'DRAFT_READY', sendState: 'IDLE' },
    orderBy: { createdAt: 'asc' },
    take: 100,
    select: { id: true, messages: { ...latestDraft, where: latestDraft.where } },
  })
  const ids = drafts.map((d) => d.messages[0]?.pendingActionId).filter((x): x is string => !!x)
  const dead = ids.length
    ? new Set(
        (
          await prisma.agentPendingAction.findMany({
            where: { id: { in: ids }, status: { in: ['EXPIRED', 'REJECTED', 'FAILED'] } },
            select: { id: true },
          })
        ).map((a) => a.id)
      )
    : new Set<string>()
  let reopened = 0
  for (const d of drafts) {
    const aid = d.messages[0]?.pendingActionId
    if (!aid || !dead.has(aid)) continue
    const r = await prisma.inquiryConversation.updateMany({
      where: { id: d.id, status: 'DRAFT_READY' },
      data: { status: 'NEEDS_REPLY' },
    })
    reopened += r.count
  }

  // 6) 보충 질문 호출 기록 90일 지난 행 삭제(하루 여러 번 돌아도 무해)
  await prisma.inquiryFollowupLog.deleteMany({
    where: { createdAt: { lt: new Date(t - 90 * 24 * 60 * MIN) } },
  })

  return {
    triageFailed: failed.count,
    triageRetried: pending.length,
    sendUnknown: stuck.count,
    notified,
    draftsReopened: reopened,
  }
}
