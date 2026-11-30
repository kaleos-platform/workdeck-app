import { withCronRun } from '@/lib/cron/with-cron-run'
import { runInquiryRetentionSweep } from '@/lib/inquiry/retention'

export const runtime = 'nodejs'
export const maxDuration = 300

/**
 * GET /api/cron/inquiry-retention — Vercel cron 전용(하루 1회, KST 03:00).
 * 문의 원문 보관 만료 파기·스팸 30일·분석 기록 3년 삭제·남은 Slack 메시지 대체. 응답은 건수만.
 * 인증(CRON_SECRET)과 실행 이력은 withCronRun 이 담당한다.
 */
export const GET = withCronRun('/api/cron/inquiry-retention', async () =>
  runInquiryRetentionSweep()
)
