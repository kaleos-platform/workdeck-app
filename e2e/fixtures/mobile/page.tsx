// 테스트 사본에만 설치한다. 실제 앱과 같은 스크롤 영역과 여백을 사용한다.
import { MobileNavigation } from '@/components/layout/mobile-navigation'
import { Sidebar } from '@/components/layout/sidebar'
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
  if (screen === 'navigation') {
    const props = {
      variant: 'seller-hub' as const,
      currentSpaceId: 'space-0',
      spaces: ['작업공간이름'.repeat(5), '마케팅', '운영', '디자인', '재무'].map((name, i) => ({
        id: `space-${i}`,
        name,
        role: 'OWNER' as const,
      })),
      activeDecks: [
        { id: 'seller-hub', name: '브랜드 운영' },
        { id: 'coupang-ads', name: '쿠팡 광고 관리' },
      ],
    }
    return (
      <main className="flex h-dvh">
        <div className="hidden md:block">
          <Sidebar {...props} />
        </div>
        <div className="flex h-14 items-center">
          <MobileNavigation {...props} />
        </div>
      </main>
    )
  }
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
