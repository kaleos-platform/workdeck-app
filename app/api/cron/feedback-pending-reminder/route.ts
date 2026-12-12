import { withCronRun } from '@/lib/cron/with-cron-run'
import { runFeedbackPendingReminder } from '@/lib/feedback/pending-reminder'

export const runtime = 'nodejs'

export const GET = withCronRun(
  '/api/cron/feedback-pending-reminder',
  async () => runFeedbackPendingReminder(new Date()),
  'cron-secret',
  (detail) => detail.pending === 0 || detail.posted === true
)
