import { withCronRun } from '@/lib/cron/with-cron-run'
import { runTrialNoticeSweep } from '@/lib/billing/trial-notice'

export const runtime = 'nodejs'

/**
 * GET /api/cron/trial-notices — Vercel cron(매일 00:30 UTC = 09:30 KST).
 * 업무별 체험 종료 1~3일 전·종료 후 7일 이내에 공간 소유자에게 안내 메일을 보낸다.
 * 발송 스위치: env TRIAL_NOTICE_MAIL_ENABLED=1 일 때만 발송(꺼져 있으면 건수만 센다).
 * `?dryRun=1` 은 스위치와 무관하게 보내지도 원장을 쓰지도 않고 후보 목록(공간명·업무·종류)만 돌려준다.
 */
export const GET = withCronRun(
  '/api/cron/trial-notices',
  async (request) =>
    runTrialNoticeSweep({
      dryRun: request.nextUrl.searchParams.get('dryRun') === '1',
      enabled: process.env.TRIAL_NOTICE_MAIL_ENABLED === '1',
    }),
  'cron-secret',
  (detail) => detail.failed === 0
)
