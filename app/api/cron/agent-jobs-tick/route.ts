import { withCronRun } from '@/lib/cron/with-cron-run'
import { runJobsTick } from '@/lib/agent/jobs/tick'

export const runtime = 'nodejs'

/**
 * GET /api/cron/agent-jobs-tick — 5분마다 Job 복구·카드 갱신·승인 건수 재조정.
 * 메신저 게이트웨이 tick(drainThread 로 예산을 다 쓸 수 있다)과 예산이 섞이지 않도록 따로 둔다.
 * 단계 예산은 jobs/tick.ts 가 정한다(총 280초, 단계별 최소 처리량).
 */
export const GET = withCronRun('/api/cron/agent-jobs-tick', () => runJobsTick())
