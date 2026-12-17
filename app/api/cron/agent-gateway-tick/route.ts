import { prisma } from '@/lib/prisma'
import { withCronRun } from '@/lib/cron/with-cron-run'
import { pendingInboxIds, processInbox } from '@/lib/agent/turns/inbox'
import { deliverReply } from '@/lib/agent/turns/reply'
import { drainThread, reapExpired, RUNNING_TTL_MS, stalledThreads } from '@/lib/agent/turns/queue'
import { runAndFinishTurn } from '@/lib/agent/turns/workdeck-executor'
import { remainingMs } from '@/lib/agent/turns/types'
import { stuckLanes } from '@/lib/agent/turns/lane'
import { sendSystemNotification } from '@/lib/slack/send-notification'

export const runtime = 'nodejs'

const BUDGET_MS = 280_000
/** 수신함·답글 한 건을 시작하려면 남아 있어야 하는 최소 시간. */
const MIN_STEP_MS = 15_000
/** 막힌 Hermes 칸 알림 재발송 간격 — tick(5분)마다 같은 알림이 반복되지 않게 한다. */
const LANE_RENOTIFY_MS = 60 * 60_000

/**
 * GET /api/cron/agent-gateway-tick — 5분마다 메신저 게이트웨이를 이어 돌린다.
 * 수신함 재시도 → 기한 지난 작업 정리 → 답글 재시도 → 멈춘 스레드 재개. 모두 오래된 것부터 처리하므로
 * 시간이 모자라 건너뛴 것은 다음 실행이 이어받는다(별도 커서 없음).
 */
export const GET = withCronRun('/api/cron/agent-gateway-tick', async () => {
  const deadline = { endsAt: Date.now() + BUDGET_MS }
  let skippedForBudget = 0

  let inbox = 0
  const inboxIds = await pendingInboxIds(20)
  for (const id of inboxIds) {
    if (remainingMs(deadline) < MIN_STEP_MS) {
      skippedForBudget += inboxIds.length - inbox
      break
    }
    await processInbox(id, deadline)
    inbox++
  }

  let reaped = 0
  if (remainingMs(deadline) < MIN_STEP_MS) skippedForBudget++
  else reaped = (await reapExpired(deadline)).length

  // 상태로 고른다 — 점유 시각만으로 고르면 NEEDS_REVIEW(사람 확인 대기)까지 집어 든다.
  const now = new Date()
  const replyRows = await prisma.agentTurn.findMany({
    where: {
      OR: [
        { replyStatus: { in: ['PENDING', 'UNKNOWN'] } },
        { replyStatus: 'POSTING', replyLeaseUntil: { lt: now } },
      ],
    },
    orderBy: { finishedAt: 'asc' },
    take: 50,
    select: { id: true },
  })
  let replies = 0
  for (const r of replyRows) {
    if (remainingMs(deadline) < MIN_STEP_MS) {
      skippedForBudget += replyRows.length - replies
      break
    }
    await deliverReply(r.id, deadline)
    replies++
  }
  const needsReview = await prisma.agentTurn.count({ where: { replyStatus: 'NEEDS_REVIEW' } })

  let resumed = 0
  const stalled = await stalledThreads()
  for (const s of stalled) {
    // drainThread 는 workdeck 작업 하나의 실행 시간이 남아 있을 때만 돈다.
    if (remainingMs(deadline) <= RUNNING_TTL_MS.workdeck) {
      skippedForBudget += stalled.length - resumed
      break
    }
    await drainThread(s, deadline, (t) => runAndFinishTurn(t, deadline))
    resumed++
  }

  // 막힌 Hermes 칸(30분 넘게 turn 이 끝났는데 종료 확인이 없거나 uncertain)은 관리자만 풀 수 있어 사람에게 알린다.
  // 알림 단계 실패가 앞 단계 처리 결과 기록을 막지 않게 감싼다.
  let stuckCount = 0
  let laneAlerted = false
  try {
    const stuck = await stuckLanes(new Date())
    stuckCount = stuck.length
    if (stuck.length > 0) {
      const recent = await prisma.cronRun.findFirst({
        where: {
          path: '/api/cron/agent-gateway-tick',
          startedAt: { gte: new Date(Date.now() - LANE_RENOTIFY_MS) },
          detail: { path: ['laneAlerted'], equals: true },
        },
        select: { id: true },
      })
      if (!recent) {
        const text = `:warning: Hermes 실행 칸이 막혀 있습니다 — ${stuck
          .map((l) => `${l.agentId}/${l.lane}${l.uncertainAt ? '(uncertain)' : ''}`)
          .join(', ')}. scripts/agent-lane.ts 로 확인·해제하세요(busy 칸은 clear --force-busy).`
        laneAlerted = Boolean(
          await sendSystemNotification({
            blocks: [{ type: 'section', text: { type: 'mrkdwn', text } }],
            text,
          })
        )
      }
    }
  } catch (e) {
    console.error(
      '[agent-gateway-tick] 막힌 칸 알림 실패:',
      e instanceof Error ? e.name : 'unknown'
    )
  }

  return {
    inbox,
    reaped,
    replies,
    needsReview,
    resumed,
    skippedForBudget,
    stuckLanes: stuckCount,
    laneAlerted,
  }
})
