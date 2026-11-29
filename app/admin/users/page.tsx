import { notFound, redirect } from 'next/navigation'
import { requireAdminPermission } from '@/lib/admin/auth'
import { mfaStepUpPath } from '@/lib/auth/mfa-policy'
import { UsersTable } from '@/components/admin/users-table'

export default async function AdminUsersPage() {
  const auth = await requireAdminPermission('USERS')
  if (!auth.ok && auth.reason === 'MFA_REQUIRED') redirect(mfaStepUpPath('/admin/users'))
  if (!auth.ok) notFound()

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-lg font-semibold">사용자</h1>
        <p className="text-sm text-muted-foreground">전체 사용자 검색 및 계정 관리</p>
      </div>
      <UsersTable />
    </div>
  )
}
