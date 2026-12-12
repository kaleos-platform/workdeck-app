import { withCronRun } from '@/lib/cron/with-cron-run'
import { runInquiryPendingReminder } from '@/lib/inquiry/pending-reminder'

export const runtime = 'nodejs'

export const GET = withCronRun(
  '/api/cron/inquiry-pending-reminder',
  async () => runInquiryPendingReminder(new Date()),
  'cron-secret',
  (detail) => detail.failed === 0
)
