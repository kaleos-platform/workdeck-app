import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import type { AdminMetrics } from '@/lib/admin/metrics'

// 대시보드 KPI 카드 6개(가입자 2 · 매출·유료 고객 4) — 서버 컴포넌트, 프레젠테이션 전용 (패턴: billing-dashboard.tsx)
function formatKrw(n: number) {
  return `${n.toLocaleString('ko-KR')}원`
}

function formatSigned(n: number) {
  return n > 0 ? `+${n}` : `${n}`
}

export function MetricCards({
  metrics,
  show,
}: {
  metrics: AdminMetrics
  // 권한별 노출(visibleMetricGroups). 둘 다 false 면 호출측이 렌더하지 않는다.
  show: { users: boolean; revenue: boolean }
}) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3">
      {show.users && (
        <>
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>신규 가입자</CardDescription>
              <CardTitle className="text-2xl tabular-nums">{metrics.newUsers7d}명</CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              <p className="text-xs text-muted-foreground">최근 7일</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardDescription>전체 사용자</CardDescription>
              <CardTitle className="text-2xl tabular-nums">{metrics.totalUsers}명</CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              <p className="text-xs break-keep text-muted-foreground">
                가입한 모든 계정(운영자·테스트·정지 포함, 삭제 제외)
              </p>
            </CardContent>
          </Card>
        </>
      )}

      {show.revenue && (
        <>
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>유료 고객</CardDescription>
              <CardTitle className="text-2xl tabular-nums">
                {metrics.paidCustomers.current}곳
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-0.5 pt-0 break-keep">
              <p className="text-xs text-muted-foreground tabular-nums">
                지난달 말 대비 {formatSigned(metrics.paidCustomers.delta)}
              </p>
              <p className="text-xs text-muted-foreground tabular-nums">
                신규 {metrics.paidCustomers.newCount} · 해지 {metrics.paidCustomers.churnedCount}
              </p>
              <p className="text-xs text-muted-foreground tabular-nums">
                소속 사용자 {metrics.paidCustomers.users}명 · 결제 기간 기준
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardDescription>신규 결제 금액</CardDescription>
              <CardTitle className="text-2xl tabular-nums">
                {formatKrw(metrics.newRevenue7dAmount)}
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              <p className="text-xs text-muted-foreground">최근 7일 · VAT 포함</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardDescription>MRR</CardDescription>
              <CardTitle className="text-2xl tabular-nums">
                {formatKrw(metrics.mrr.actualSupply)}
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              <p className="text-xs text-muted-foreground">
                VAT 포함 {formatKrw(metrics.mrr.actualAmount)} · 잠재{' '}
                {formatKrw(metrics.mrr.potentialSupply)}(활성 deck 기준, 면제 포함)
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardDescription>ARR</CardDescription>
              <CardTitle className="text-2xl tabular-nums">
                {formatKrw(metrics.arr.actualSupply)}
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              <p className="text-xs text-muted-foreground">
                VAT 포함 {formatKrw(metrics.arr.actualAmount)} · 잠재{' '}
                {formatKrw(metrics.arr.potentialSupply)}(활성 deck 기준, 면제 포함)
              </p>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  )
}
