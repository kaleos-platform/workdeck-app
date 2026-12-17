import { CardFooterLink } from '@/components/sh/home/card-primitives'
import { OnboardingProgressCard } from '@/components/sh/home/onboarding-progress-card'
import { ShippingTodayCard } from '@/components/sh/home/shipping-today-card'
import { StockAlertsCard } from '@/components/sh/home/stock-alerts-card'

export default function Page() {
  return (
    <div className="space-y-4">
      <OnboardingProgressCard />
      <StockAlertsCard />
      <ShippingTodayCard />
      <CardFooterLink href="/my-deck" label="판매분석" />
    </div>
  )
}
