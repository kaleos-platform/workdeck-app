import { notFound, redirect } from 'next/navigation'
import { requireAdminPermission } from '@/lib/admin/auth'
import { mfaStepUpPath } from '@/lib/auth/mfa-policy'
import { BillingSpaceDetail } from '@/components/admin/billing-space-detail'

export default async function AdminBillingSpacePage({
  params,
}: {
  params: Promise<{ spaceId: string }>
}) {
  const auth = await requireAdminPermission('BILLING')
  const { spaceId } = await params
  if (!auth.ok && auth.reason === 'MFA_REQUIRED')
    redirect(mfaStepUpPath(`/admin/billing/${spaceId}`))
  if (!auth.ok) notFound()
  return <BillingSpaceDetail spaceId={spaceId} />
}
