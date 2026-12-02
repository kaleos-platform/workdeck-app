import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireAdminPermission } from '@/lib/admin/auth'
import { prisma } from '@/lib/prisma'
import { FeedbackDetail } from '@/components/admin/feedback-detail'
import { submitterOf } from '@/lib/feedback/submitter'
import { attachmentDeleteAt } from '@/lib/feedback/policy'

export default async function AdminFeedbackDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const auth = await requireAdminPermission('FEEDBACK')
  if (!auth.ok) notFound()

  const { id } = await params
  const f = await prisma.userFeedback.findUnique({
    where: { id },
    include: {
      user: { select: { email: true } },
      space: { select: { name: true } },
      replies: {
        orderBy: { createdAt: 'asc' },
        include: { sender: { select: { email: true } } },
      },
    },
  })
  if (!f) notFound()

  const recipient =
    f.agentLabel !== null
      ? { reason: '에이전트가 접수한 의견은 답변 메일을 보낼 수 없습니다.' }
      : f.user?.email
        ? { email: f.user.email.trim().toLowerCase() }
        : { reason: '제출자 이메일이 없어 답변 메일을 보낼 수 없습니다.' }

  return (
    <div className="flex flex-col gap-4">
      <Link href="/admin/feedback" className="text-sm text-muted-foreground hover:text-foreground">
        ← 의견 목록
      </Link>
      <FeedbackDetail
        feedback={{
          id: f.id,
          type: f.type,
          status: f.status,
          body: f.body,
          pagePath: f.pagePath,
          userAgent: f.userAgent,
          submitter: submitterOf(f.agentLabel, f.user?.email),
          spaceName: f.space?.name ?? null,
          memo: f.memo ?? '',
          createdAt: f.createdAt.toISOString(),
          deleteAt: attachmentDeleteAt(f.status, f.closedAt)?.toISOString() ?? null,
        }}
        recipient={recipient}
        replyTo={
          process.env.FEEDBACK_REPLY_TO ?? process.env.LEAD_NOTIFY_TO ?? 'hello@workdeck.work'
        }
        replies={f.replies.map((r) => ({
          id: r.id,
          body: r.body,
          status: r.status,
          attempt: r.attempt,
          errorCode: r.errorCode,
          senderEmail: r.sender?.email ?? null,
          toEmail: r.toEmail,
          replyTo: r.replyTo,
          markDone: r.markDone,
          createdAt: r.createdAt.toISOString(),
          attemptAt: r.attemptAt.toISOString(),
          sentAt: r.sentAt?.toISOString() ?? null,
        }))}
      />
    </div>
  )
}
