import { withCronRun } from '@/lib/cron/with-cron-run'
import { runNaverAdsCollect } from '@/lib/naver-ads/collect'

export const runtime = 'nodejs'
export const maxDuration = 300

/** GET /api/cron/naver-ads-collect — KST 새벽에 15분 간격으로 돌며 200초 예산만큼 받고 나머지는 다음 실행이 이어받는다. */
export const GET = withCronRun(
  '/api/cron/naver-ads-collect',
  async () => runNaverAdsCollect({ deadlineMs: Date.now() + 200_000 }),
  'cron-secret',
  (d) => (d.failed as number) === 0
)
