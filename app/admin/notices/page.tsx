import { notFound, redirect } from 'next/navigation'
import { requireAdminPermission } from '@/lib/admin/auth'
import { mfaStepUpPath } from '@/lib/auth/mfa-policy'
import { prisma } from '@/lib/prisma'
import { NoticesManager } from '@/components/admin/notices-manager'

export default async function AdminNoticesPage() {
  const auth = await requireAdminPermission('NOTICES')
  if (!auth.ok && auth.reason === 'MFA_REQUIRED') redirect(mfaStepUpPath('/admin/notices'))
  if (!auth.ok) notFound()

  const rows = await prisma.serviceNotice.findMany({
    orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
    take: 200,
  })

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">서비스 공지</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          장애·점검 안내를 앱 화면 맨 위에 띄웁니다. 기간 안의 켜진 공지 중 가장 최근에 시작한 1개만
          표시되며, 열린 화면에는 최대 1분 안에 반영됩니다.
        </p>
      </div>
      <NoticesManager
        notices={rows.map((n) => ({
          id: n.id,
          level: n.level,
          message: n.message,
          linkUrl: n.linkUrl,
          startsAt: n.startsAt.toISOString(),
          endsAt: n.endsAt?.toISOString() ?? null,
          active: n.active,
          updatedAt: n.updatedAt.toISOString(),
        }))}
      />
    </div>
  )
}
