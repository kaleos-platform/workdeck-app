import { notFound, redirect } from 'next/navigation'
import { requireAdminPermission } from '@/lib/admin/auth'
import { listOperators } from '@/lib/admin/operators'
import { mfaStepUpPath } from '@/lib/auth/mfa-policy'
import { OperatorsTable } from '@/components/admin/operators-table'

export default async function AdminOperatorsPage() {
  const auth = await requireAdminPermission('OPERATORS')
  if (!auth.ok && auth.reason === 'MFA_REQUIRED') redirect(mfaStepUpPath('/admin/operators'))
  if (!auth.ok) notFound()

  const operators = await listOperators()

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">운영자 권한</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          운영자마다 쓸 수 있는 어드민 메뉴를 정합니다. 바꾸면 바로 적용되고 감사 로그에 남습니다.
        </p>
      </div>
      <OperatorsTable
        operators={operators}
        currentUserId={auth.user.id}
        currentUserPermissions={auth.user.permissions}
      />
    </div>
  )
}
