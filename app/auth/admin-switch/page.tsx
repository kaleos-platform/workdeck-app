import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { notFound, redirect } from 'next/navigation'
import { requireOperator } from '@/lib/admin/auth'
import { buildAdminUrl, buildAppUrl, isAdminHost } from '@/lib/domain'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { AdminSwitchAccountButton } from '@/components/admin/admin-switch-account-button'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { robots: { index: false, follow: false } }

export default async function AdminSwitchPage() {
  // 분리 도메인(운영)에서는 어드민 호스트에서만 노출한다.
  if (buildAppUrl('/') !== buildAdminUrl('/')) {
    const h = await headers()
    if (!isAdminHost(h.get('x-forwarded-host') ?? h.get('host'))) notFound()
  }

  const result = await requireOperator()
  if (result.ok || result.reason === 'MFA_REQUIRED') redirect('/admin')
  if (!result.signedInEmail) redirect('/login?redirectTo=%2Fadmin')

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>이 계정은 운영 어드민 권한이 없습니다</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm break-all text-muted-foreground">
            현재 로그인 계정: {result.signedInEmail}
          </p>
          <AdminSwitchAccountButton />
        </CardContent>
      </Card>
    </main>
  )
}
