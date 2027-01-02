import { runCompanyFileCleanup } from '@/lib/company-admin/cleanup'
import { withCronRun } from '@/lib/cron/with-cron-run'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** GET /api/cron/company-admin-file-cleanup — Vercel cron 전용(30분마다). 응답은 건수만. */
export const GET = withCronRun('/api/cron/company-admin-file-cleanup', async () =>
  runCompanyFileCleanup()
)
