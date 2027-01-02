import { redirect } from 'next/navigation'
import { getUser } from '@/hooks/use-user'
import { SETTINGS_BILLING_PATH } from '@/lib/deck-routes'
import { GoogleTag } from '@/components/analytics/google-tag'
import { SubscriptionSettingsClient } from '@/components/billing/subscription-settings-client'
import { loadShellContext } from '@/lib/workspace-shell'
import { SpaceParamSwitch } from '@/components/billing/space-param-switch'
import { RoleRequired } from '@/components/settings/role-required'
import { ExportLinkEntry } from '@/components/company-admin/export/export-link-entry'
import { hasRole } from '@/lib/auth/roles'

// 구독 업무 관리 — 구독 상태와 업무별 구독. 결제수단·결제 내역은 /settings/payments.
export default async function SubscriptionSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ space?: string | string[] }>
}) {
  const user = await getUser()
  if (!user) {
    redirect(`/login?redirectTo=${encodeURIComponent(SETTINGS_BILLING_PATH)}`)
  }
  const shell = await loadShellContext(user.id)
  const role = shell?.role ?? 'MEMBER'
  const currentSpaceId = shell?.spaceId ?? undefined
  // ?space= 처리가 끝나기 전에는 구독 화면을 렌더하지 않는다(다른 공간에서 조작 방지).
  const switching = Boolean((await searchParams).space)

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">업무 구독</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          워크스페이스에서 이용할 업무를 구독하고 관리하세요.
        </p>
      </div>

      <SpaceParamSwitch currentSpaceId={currentSpaceId ?? ''} />
      {/* 내보내기는 ADMIN 도 하므로 OWNER 전용 구독 화면 밖에 둔다. */}
      {!switching && currentSpaceId && (
        <ExportLinkEntry spaceId={currentSpaceId} allowed={hasRole(role, 'ADMIN')} />
      )}
      {!switching && (
        <RoleRequired role={role} min="OWNER">
          <SubscriptionSettingsClient currentSpaceId={currentSpaceId} />
        </RoleRequired>
      )}
      <GoogleTag />
    </div>
  )
}
