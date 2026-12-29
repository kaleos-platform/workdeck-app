import { withCronRun } from '@/lib/cron/with-cron-run'
import { runInquiryAttachmentCleanup } from '@/lib/inquiry/attachments/cleanup'

export const runtime = 'nodejs'
export const maxDuration = 60

/** GET /api/cron/inquiry-attachment-cleanup — Vercel cron 전용(하루 1회, KST 04:00). 응답은 건수만. */
export const GET = withCronRun('/api/cron/inquiry-attachment-cleanup', async () =>
  runInquiryAttachmentCleanup()
)
