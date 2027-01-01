/**
 * 문의 재처리 cron 본체 — 분석 재시도·발송 중 정체 정리·Slack 알림 재시도·초안 만료 정리.
 * 반환은 처리 건수만(개인정보 없음).
 */
import { prisma } from '@/lib/prisma'
import { notifyPendingAction } from '@/lib/slack/notify-pending-action'
import { proposeInquiryReply } from '@/lib/inquiry/reply'
import { triageConversation, TRIAGE_MAX_ATTEMPTS } from '@/lib/inquiry/ai-triage'
import { confirmWorkdeckSends } from '@/lib/inquiry/workdeck-send'
import { isNotifyEligible, postInquiryNew, NOTIFY_MAX_ATTEMPTS } from '@/lib/inquiry/notify'

const MIN = 60 * 1000
const BATCH = 10

/** 대화의 가장 최근 초안 메시지(action 연결 여부와 무관) */
const latestDraft = {
  where: { direction: 'OUTBOUND_DRAFT' as const },
  orderBy: { createdAt: 'desc' as const },
  take: 1,
  select: { id: true, pendingActionId: true },
}
const DAY = 24 * 60 * MIN
/** 분석 시도권 리스 — 이 시간 안에 획득된 시도는 진행 중으로 보고 cron 이 건드리지 않는다 */
const TRIAGE_LEASE_MS = 2 * MIN

export async function runInquiryTriageSweep(now = new Date()) {
  const t = now.getTime()

  // 시도권 리스가 끝났거나 한 번도 획득하지 않은 건만 cron 대상
  const leaseExpired = {
    OR: [{ triageClaimedAt: null }, { triageClaimedAt: { lt: new Date(t - TRIAGE_LEASE_MS) } }],
  }

  // 1) 3회 시도하고도 PENDING 인 건은 실패 처리(마지막 시도가 진행 중이면 리스가 끝난 뒤에)
  const failed = await prisma.inquiryConversation.updateMany({
    where: {
      triageState: 'PENDING',
      triageAttempts: { gte: TRIAGE_MAX_ATTEMPTS },
      ...leaseExpired,
    },
    data: { triageState: 'FAILED' },
  })

  // 2) 분석 재시도(제출 직후 after 가 처리 중일 수 있어 2분 뒤부터)
  const pending = await prisma.inquiryConversation.findMany({
    where: {
      triageState: 'PENDING',
      triageAttempts: { lt: TRIAGE_MAX_ATTEMPTS },
      rawPurgedAt: null,
      createdAt: { lt: new Date(t - 2 * MIN) },
      ...leaseExpired,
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

  // 3.2) 워크덱 기본 발송 결과 불명 — 같은 키·같은 본문으로 다시 확인해 서버가 확정한다(Gmail 의 수동 확인 대체)
  const workdeck = await confirmWorkdeckSends(now).catch((err) => {
    console.error('[inquiry-sweep] 워크덱 발송 확정 실패', {
      name: err instanceof Error ? err.name : typeof err,
    })
    return { confirmed: 0, released: 0, gaveUp: 0, repaired: 0 }
  })

  // 3.5) 초안은 저장됐는데 승인 요청 생성이 실패한 DRAFT_READY 복구 — 멱등키(inquiry-reply:<messageId>)라 중복 없음.
  // 실패 누적은 notifyAttempts 로 센다. 2회 실패한 건은 초안 없는 알림으로 폴백(postInquiryNew final 이 3번째 시도권을 쓴다).
  const orphanDrafts = await prisma.inquiryConversation.findMany({
    where: {
      status: 'DRAFT_READY',
      sendState: 'IDLE',
      rawPurgedAt: null,
      notifiedAt: null,
      notifyAttempts: { lt: NOTIFY_MAX_ATTEMPTS },
      createdAt: { lt: new Date(t - 5 * MIN) },
      messages: { some: { direction: 'OUTBOUND_DRAFT', pendingActionId: null } },
    },
    orderBy: { createdAt: 'asc' },
    take: BATCH,
    select: {
      id: true,
      spaceId: true,
      notifyAttempts: true,
      slackMessageTs: true,
      messages: latestDraft,
    },
  })
  let proposeRecovered = 0
  for (const conv of orphanDrafts) {
    const msg = conv.messages[0]
    if (!msg || msg.pendingActionId) continue // 최신 초안은 정상(오래된 고아 메시지만 있음)
    if (conv.notifyAttempts >= NOTIFY_MAX_ATTEMPTS - 1) {
      await postInquiryNew(conv.id, { final: true })
      continue
    }
    const claim = await prisma.inquiryConversation.updateMany({
      where: { id: conv.id, notifyAttempts: conv.notifyAttempts, notifiedAt: null },
      data: { notifyAttempts: conv.notifyAttempts + 1 },
    })
    if (claim.count !== 1) continue
    // 루트를 먼저 올려야 승인 카드가 스레드로 붙는다
    if (!conv.slackMessageTs) await postInquiryNew(conv.id, { final: false })
    try {
      const res = await proposeInquiryReply({
        spaceId: conv.spaceId,
        conversationId: conv.id,
        messageId: msg.id,
        source: 'SYSTEM',
        actor: { type: 'system', id: 'inquiry-triage' },
      })
      proposeRecovered++
      const action = await prisma.agentPendingAction.findUnique({
        where: { id: res.actionId },
        select: { slackMessageTs: true },
      })
      if (action?.slackMessageTs) {
        await prisma.inquiryConversation.updateMany({
          where: { id: conv.id, notifiedAt: null },
          data: { notifiedAt: now },
        })
      }
    } catch (err) {
      console.error('[inquiry-sweep] 승인 요청 재생성 실패', {
        name: err instanceof Error ? err.name : typeof err,
      })
    }
  }

  // 4) Slack 재시도 — 분석 직후 진행 중인 게시와 겹치지 않게 5분 지난 건만
  const toNotify = await prisma.inquiryConversation.findMany({
    where: {
      // FAILED 도 포함 — 분석에 실패해도 문의가 조용히 묻히면 안 된다(초안이 없으니 초안 없는 알림)
      triageState: { in: ['DONE', 'FAILED'] },
      rawPurgedAt: null,
      notifiedAt: null,
      notifyAttempts: { lt: NOTIFY_MAX_ATTEMPTS },
      // 스팸·이미 처리 끝난 문의는 늦은 알림 대상이 아니다
      // 보류는 루트 알림만 — 배포 전에 쌓인 보류 건에 늦은 알림이 가지 않게 최근 1일만
      OR: [
        { status: { in: ['NEEDS_REPLY', 'DRAFT_READY'] } },
        { status: 'ON_HOLD', createdAt: { gte: new Date(t - DAY) } },
      ],
      createdAt: { lt: new Date(t - 5 * MIN) },
    },
    orderBy: { createdAt: 'asc' },
    take: BATCH,
    select: {
      id: true,
      status: true,
      notifyAttempts: true,
      slackMessageTs: true,
      messages: {
        where: { direction: 'INBOUND' },
        orderBy: { createdAt: 'asc' },
        take: 1,
        select: { aiMeta: true },
      },
    },
  })
  let notified = 0
  for (const conv of toNotify) {
    if (!isNotifyEligible(conv, conv.messages[0]?.aiMeta)) {
      // 알림 대상 아님 표시 — 시도 횟수를 최대로 올려 재조회 대상에서 빠지게 한다(배치 고착 방지)
      await prisma.inquiryConversation.updateMany({
        where: { id: conv.id, notifiedAt: null },
        data: { notifyAttempts: NOTIFY_MAX_ATTEMPTS },
      })
      continue
    }
    const draft = (
      await prisma.inquiryMessage.findMany({
        where: { conversationId: conv.id, ...latestDraft.where },
        orderBy: latestDraft.orderBy,
        take: 1,
        select: latestDraft.select,
      })
    )[0]
    // 초안은 있는데 승인 요청이 없는 DRAFT_READY — 3.5 단계가 먼저 재시도하게 둔다(2회 실패 뒤에야 폴백)
    if (
      draft &&
      !draft.pendingActionId &&
      conv.status === 'DRAFT_READY' &&
      conv.notifyAttempts < NOTIFY_MAX_ATTEMPTS - 1
    )
      continue
    // 보류 중엔 승인 요청을 보내지 않는다(보류 때 거절된 action 이 남아 있어도 루트만)
    const pendingActionId = conv.status === 'ON_HOLD' ? null : draft?.pendingActionId
    const action = pendingActionId
      ? await prisma.agentPendingAction.findUnique({
          where: { id: pendingActionId },
          select: { id: true, status: true, slackMessageTs: true },
        })
      : null
    if (!action) {
      if ((await postInquiryNew(conv.id, { final: true })).ok) notified++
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
        data: { notifiedAt: now },
      })
      notified++
      continue
    }
    if (!conv.slackMessageTs) await postInquiryNew(conv.id, { final: false })
    const res = await notifyPendingAction(action.id)
    if (res.ok) {
      await prisma.inquiryConversation.update({
        where: { id: conv.id },
        data: { notifiedAt: now },
      })
      notified++
    }
  }

  // 5) 초안 action 이 만료·거절·실패로 끝난 DRAFT_READY → NEEDS_REPLY.
  // 끝난 action 부터(최근 2일) 조회해, 유효 action 을 가진 오래된 대화가 배치를 점유하지 못하게 한다.
  const ended = await prisma.agentPendingAction.findMany({
    where: {
      actionType: 'inquiry.reply.send',
      status: { in: ['EXPIRED', 'REJECTED', 'FAILED'] },
      updatedAt: { gte: new Date(t - 2 * DAY) },
    },
    orderBy: { updatedAt: 'desc' },
    take: 200,
    select: { payload: true },
  })
  const endedRefs = ended.flatMap((a) => {
    const { conversationId, messageId } = (a.payload ?? {}) as {
      conversationId?: unknown
      messageId?: unknown
    }
    return typeof conversationId === 'string' && typeof messageId === 'string'
      ? [{ conversationId, messageId }]
      : []
  })
  // 대화는 한 번에 조회한다(action 마다 개별 조회하지 않는다)
  const endedConvs = endedRefs.length
    ? await prisma.inquiryConversation.findMany({
        where: { id: { in: [...new Set(endedRefs.map((r) => r.conversationId))] } },
        select: { id: true, status: true, sendState: true, messages: latestDraft },
      })
    : []
  const convById = new Map(endedConvs.map((c) => [c.id, c]))
  let reopened = 0
  for (const { conversationId, messageId } of endedRefs) {
    const conv = convById.get(conversationId)
    // 그 메시지가 대화의 최신 초안이고 아직 DRAFT_READY 일 때만(다시 만든 초안은 건드리지 않는다)
    if (!conv || conv.status !== 'DRAFT_READY' || conv.sendState !== 'IDLE') continue
    if (conv.messages[0]?.id !== messageId) continue
    const r = await prisma.inquiryConversation.updateMany({
      where: { id: conversationId, status: 'DRAFT_READY' },
      data: { status: 'NEEDS_REPLY' },
    })
    if (r.count === 1) convById.delete(conversationId) // 같은 대화를 두 번 세지 않는다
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
    workdeckConfirmed: workdeck.confirmed,
    workdeckReleased: workdeck.released,
    workdeckGaveUp: workdeck.gaveUp,
    notified,
    proposeRecovered,
    draftsReopened: reopened,
  }
}
