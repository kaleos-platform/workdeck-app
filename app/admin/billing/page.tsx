import { notFound, redirect } from 'next/navigation'
import { requireAdminPermission } from '@/lib/admin/auth'
import { mfaStepUpPath } from '@/lib/auth/mfa-policy'
import { BillingDashboard } from '@/components/admin/billing-dashboard'

export default async function AdminBillingPage() {
  const auth = await requireAdminPermission('BILLING')
  if (!auth.ok && auth.reason === 'MFA_REQUIRED') redirect(mfaStepUpPath('/admin/billing'))
  if (!auth.ok) notFound()

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">결제 관리</h1>
        <p className="text-sm text-muted-foreground">
          Deck 과금 모드와 가격, 최근 청구 내역을 관리합니다
        </p>
      </div>
      <BillingDashboard />
    </div>
  )
}
