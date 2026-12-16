// 테스트 사본에만 설치한다. 실제 앱과 같은 스크롤 영역과 여백을 사용한다.
import { DashboardClient } from '@/components/dashboard/dashboard-client'
import { dashboard } from '@/e2e/fixtures/mobile/data'
import CoupangAdsSettingsPage from '@/app/d/coupang-ads/settings/page'
import { HomeSection } from '@/components/sh/home/home-section'
import { StockAlertsCard } from '@/components/sh/home/stock-alerts-card'

export default async function MobileFixture({
  searchParams,
}: {
  searchParams: Promise<{ screen?: string }>
}) {
  const { screen } = await searchParams
  return (
    <main className="h-dvh overflow-y-auto">
      <div className="p-4 md:p-8">
        {screen === 'dashboard' || screen === 'empty' ? (
          <DashboardClient
            hasData={screen === 'dashboard'}
            initialData={screen === 'dashboard' ? dashboard : undefined}
          />
        ) : screen === 'settings' ? (
          <CoupangAdsSettingsPage />
        ) : (
          <HomeSection title="재고">
            <StockAlertsCard />
          </HomeSection>
        )}
      </div>
    </main>
  )
}
