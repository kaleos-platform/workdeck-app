import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { Card, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { requireOperator } from '@/lib/admin/auth'
import { visibleMetricGroups, type AdminPermission } from '@/lib/admin/permissions'
import { mfaStepUpPath } from '@/lib/auth/mfa-policy'
import { getAdminMetrics } from '@/lib/admin/metrics'
import { MetricCards } from '@/components/admin/metric-cards'

const SECTIONS: {
  href: string
  permission: AdminPermission
  title: string
  description: string
}[] = [
  {
    href: '/admin/users',
    permission: 'USERS',
    title: '사용자',
    description: '사용자 검색, 계정 상세, ban/해제, 멤버십 관리',
  },
  {
    href: '/admin/subscriptions',
    permission: 'SUBSCRIPTIONS',
    title: '구독 현황',
    description: 'Space·덱별 이용 상태, 체험 연장과 면제 관리',
  },
  {
    href: '/admin/billing',
    permission: 'BILLING',
    title: '결제 관리',
    description: '업무 공개 상태·요금 방식·가격, 결제 이력',
  },
  {
    href: '/admin/decks',
    permission: 'DECKS',
    title: '업무 관리',
    description: '덱별 운영 기능과 관리 도구',
  },
  {
    href: '/admin/errors',
    permission: 'ERRORS',
    title: '오류',
    description: 'Sentry 운영 오류와 자동 수정 상태',
  },
  {
    href: '/admin/operators',
    permission: 'OPERATORS',
    title: '운영자 권한',
    description: '운영자별 어드민 메뉴 권한 부여·회수',
  },
]

export default async function AdminHomePage() {
  // layout 과 page 는 병렬로 렌더되므로 layout 의 가드가 이 페이지의 prisma 읽기를 막아주지 않는다 — 자체 가드.
  const auth = await requireOperator()
  if (!auth.ok && auth.reason === 'MFA_REQUIRED') redirect(mfaStepUpPath('/admin'))
  if (!auth.ok) notFound()

  // 지표는 권한 있는 묶음만 보인다(권한 0개 운영자에게 매출 노출 금지). 볼 게 없으면 조회도 안 한다.
  const show = visibleMetricGroups(auth.user.permissions)
  const metrics = show.users || show.revenue ? await getAdminMetrics() : null

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-lg font-semibold">운영 어드민</h1>
        <p className="text-sm text-muted-foreground">워크덱 운영사 전용 관리 도구</p>
      </div>

      {metrics && <MetricCards metrics={metrics} show={show} />}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {SECTIONS.filter((section) => auth.user.permissions.includes(section.permission)).map(
          (section) => (
            <Link key={section.href} href={section.href}>
              <Card className="h-full transition-colors hover:border-foreground/30">
                <CardHeader>
                  <CardTitle>{section.title}</CardTitle>
                  <CardDescription>{section.description}</CardDescription>
                </CardHeader>
              </Card>
            </Link>
          )
        )}
      </div>
    </div>
  )
}
