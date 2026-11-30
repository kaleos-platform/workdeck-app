import { withCronRun } from '@/lib/cron/with-cron-run'
import { runInquiryTriageSweep } from '@/lib/inquiry/triage-sweep'

export const runtime = 'nodejs'
export const maxDuration = 120

/**
 * GET /api/cron/inquiry-triage — Vercel cron 전용(5분마다).
 * 문의 AI 분석 재시도·발송 중 정체 정리·Slack 알림 재시도·초안 만료 정리. 응답은 건수만.
 * 인증(CRON_SECRET)과 실행 이력은 withCronRun 이 담당한다.
 */
export const GET = withCronRun('/api/cron/inquiry-triage', async () => runInquiryTriageSweep())
