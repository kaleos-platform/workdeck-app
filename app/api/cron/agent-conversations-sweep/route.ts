import { prisma } from '@/lib/prisma'
import { withCronRun } from '@/lib/cron/with-cron-run'
import { purgeableTurnIds } from '@/lib/agent/turns/queue'

export const runtime = 'nodejs'

const JOB_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

/**
 * GET /api/cron/agent-conversations-sweep — Vercel cron 호출 전용.
 *
 * 7일 이상 갱신되지 않은 대화 세션(AgentConversation)을 삭제한다(TTL).
 * Slack 스레드는 오래되면 사실상 죽으므로 히스토리를 무한 보관하지 않는다.
 * 같은 주기로 Slack 수신함(DONE·IGNORED, 7일)과 종료된 AgentTurn(purgeableTurnIds: 30일+연결 제안 종료)도 정리한다.
 *
 * Vercel cron 인증(`Authorization: Bearer ${CRON_SECRET}`)과 실행 이력 기록은
 * `withCronRun`이 담당한다.
 */
export const GET = withCronRun('/api/cron/agent-conversations-sweep', async () => {
  const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
  const { count } = await prisma.agentConversation.deleteMany({
    where: { updatedAt: { lt: cutoff } },
  })
  // FAILED 수신함은 원인 조사용으로 일부러 남긴다(재시도 3회를 넘긴 이벤트라 건수가 적다).
  const inbox = await prisma.slackEventInbox.deleteMany({
    where: { status: { in: ['DONE', 'IGNORED'] }, createdAt: { lt: cutoff } },
  })
  let turns = 0
  for (let i = 0; i < 10; i++) {
    const ids = await purgeableTurnIds(new Date())
    if (ids.length === 0) break
    // 선택 이후 상태가 바뀌었을 수 있어 종료 상태를 다시 조건에 둔다(자격은 Cascade).
    const r = await prisma.agentTurn.deleteMany({
      where: { id: { in: ids }, status: { in: ['DONE', 'FAILED'] } },
    })
    turns += r.count
    if (r.count === 0) break
  }
  // Job 정리(I5): 종료 30일 + 남은 턴 없음 + 남은 예약 없음. 턴은 위에서 먼저 지워지므로 같은 실행이나 다음 실행에 지워진다.
  const jobs = await prisma.agentJob.deleteMany({
    where: {
      status: { in: ['DONE', 'FAILED', 'CANCELED'] },
      finishedAt: { lt: new Date(Date.now() - JOB_RETENTION_MS) },
      creditReservedMicroUsd: 0,
      turns: { none: {} },
    },
  })
  return { deleted: count, inboxDeleted: inbox.count, turnsDeleted: turns, jobsDeleted: jobs.count }
})
