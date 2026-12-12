import 'server-only'
import { prisma } from '@/lib/prisma'
import { buildAdminUrl } from '@/lib/domain'
import { ENV_PREFIX, feedbackWebhookUrl, postFeedbackSlack } from '@/lib/feedback/notify'

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * 답변 대기 의견 매일 재알림 — 접수·진행 중이고 접수 후 24시간이 지났는데 보낸 답변이 없는 의견.
 * Slack 에는 건수·경과 일수·어드민 목록 링크만 싣는다(본문·작업 공간·이메일 제외).
 * 중복 실행돼도 같은 집계가 한 번 더 갈 뿐이라 별도 선점은 두지 않는다.
 */
export async function runFeedbackPendingReminder(
  now: Date
): Promise<{ pending: number; posted: boolean }> {
  const where = {
    status: { in: ['NEW', 'IN_PROGRESS'] as ('NEW' | 'IN_PROGRESS')[] },
    createdAt: { lte: new Date(now.getTime() - DAY_MS) },
    replies: { none: { status: 'SENT' as const } },
  }
  const pending = await prisma.userFeedback.count({ where })
  if (pending === 0) return { pending, posted: false }
  const oldest = await prisma.userFeedback.findFirst({
    where,
    orderBy: { createdAt: 'asc' },
    select: { createdAt: true },
  })
  const url = feedbackWebhookUrl()
  if (!url) return { pending, posted: false }
  const days = oldest ? Math.floor((now.getTime() - oldest.createdAt.getTime()) / DAY_MS) : 1
  const text = [
    `${ENV_PREFIX}:hourglass: 답변 대기 의견 ${pending}건 — 가장 오래된 건 접수 후 ${days}일`,
    `확인: ${buildAdminUrl('/admin/feedback')}`,
  ].join('\n')
  if (!(await postFeedbackSlack(url, text))) throw new Error('Slack 재알림 전송 실패')
  return { pending, posted: true }
}
