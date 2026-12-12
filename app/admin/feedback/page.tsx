import { notFound } from 'next/navigation'
import { requireAdminPermission } from '@/lib/admin/auth'
import { feedbackStorageUsedBytes } from '@/lib/feedback/usage'
import { prisma } from '@/lib/prisma'
import { FeedbackTable } from '@/components/admin/feedback-table'
import { FEEDBACK_STATUSES, FEEDBACK_TYPES, storageCapBytes } from '@/lib/feedback/policy'
import { submitterOf } from '@/lib/feedback/submitter'
import type { UserFeedbackStatus } from '@/generated/prisma/enums'

const PAGE_SIZE = 50

export default async function AdminFeedbackPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string; status?: string; source?: string; page?: string }>
}) {
  const auth = await requireAdminPermission('FEEDBACK')
  if (!auth.ok) notFound()

  const sp = await searchParams
  const type = FEEDBACK_TYPES.find((t) => t === sp.type)
  const status = FEEDBACK_STATUSES.find((s) => s === sp.status)
  const source = sp.source === 'user' || sp.source === 'agent' ? sp.source : ''
  const where = {
    type,
    status,
    ...(source === 'agent' ? { agentLabel: { not: null } } : {}),
    ...(source === 'user' ? { agentLabel: null } : {}),
  }
  const total = await prisma.userFeedback.count({ where })
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const page = Math.min(pageCount, Math.max(1, Number.parseInt(sp.page ?? '1', 10) || 1))

  const [rows, grouped, usedBytes] = await Promise.all([
    prisma.userFeedback.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: {
        id: true,
        createdAt: true,
        type: true,
        status: true,
        body: true,
        agentLabel: true,
        user: { select: { email: true } },
        space: { select: { name: true } },
        _count: {
          select: {
            attachments: { where: { deletedAt: null } },
            replies: { where: { status: 'SENT' } },
          },
        },
      },
    }),
    prisma.userFeedback.groupBy({ by: ['status'], _count: { _all: true } }),
    feedbackStorageUsedBytes(),
  ])
  const counts = Object.fromEntries(FEEDBACK_STATUSES.map((s) => [s, 0])) as Record<
    UserFeedbackStatus,
    number
  >
  for (const g of grouped) counts[g.status] = g._count._all

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">의견</h1>
        <p className="text-sm text-muted-foreground">이용자가 남긴 의견 (최신순, 50건씩)</p>
      </div>
      {process.env.NEXT_PUBLIC_APP_INQUIRY_ENABLED === '1' &&
        !!process.env.NEXT_PUBLIC_INQUIRY_FORM_ID && (
          <p className="text-sm text-muted-foreground">
            앱의 새 의견은 문의 관리(워크덱 Space)로 접수됩니다. 기존 의견은 이곳에서 계속 관리할 수
            있습니다.
          </p>
        )}
      <FeedbackTable
        rows={rows.map((r) => ({
          id: r.id,
          createdAt: r.createdAt.toISOString(),
          type: r.type,
          status: r.status,
          body: r.body.slice(0, 200),
          submitter: submitterOf(r.agentLabel, r.user?.email),
          spaceName: r.space?.name ?? null,
          attachmentCount: r._count.attachments,
          replied: r._count.replies > 0,
        }))}
        summary={{
          counts,
          totalBytes: usedBytes,
          capBytes: storageCapBytes(),
        }}
        type={type ?? ''}
        status={status ?? ''}
        source={source}
        page={page}
        pageCount={pageCount}
      />
    </div>
  )
}
