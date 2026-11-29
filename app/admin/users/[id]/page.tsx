import { notFound, redirect } from 'next/navigation'
import { requireAdminPermission } from '@/lib/admin/auth'
import { mfaStepUpPath } from '@/lib/auth/mfa-policy'
import { UserDetail } from '@/components/admin/user-detail'

export default async function AdminUserDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminPermission('USERS')
  const { id } = await params
  if (!auth.ok && auth.reason === 'MFA_REQUIRED') redirect(mfaStepUpPath(`/admin/users/${id}`))
  if (!auth.ok) notFound()
  return <UserDetail userId={id} />
}
