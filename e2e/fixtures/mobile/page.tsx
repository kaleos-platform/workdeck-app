// 테스트 사본에만 설치한다. 실제 앱과 같은 스크롤 영역과 여백을 사용한다.
import { HomeSection } from '@/components/sh/home/home-section'
import { StockAlertsCard } from '@/components/sh/home/stock-alerts-card'

export default function MobileFixture() {
  return (
    <main className="h-dvh overflow-y-auto">
      <div className="p-4 md:p-8">
        <HomeSection title="재고">
          <StockAlertsCard />
        </HomeSection>
      </div>
    </main>
  )
}
