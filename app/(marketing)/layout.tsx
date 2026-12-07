import type { Metadata } from 'next'
import Script from 'next/script'
import { Analytics } from '@vercel/analytics/react'
import { MarketingHeader } from '@/components/marketing/marketing-header'
import { MarketingFooter } from '@/components/marketing/marketing-footer'
import { GoogleTag } from '@/components/analytics/google-tag'
import { getAppOrigin, getMarketingOrigin } from '@/lib/domain'
import { siteVerification } from '@/lib/marketing/seo'

export const metadata: Metadata = {
  metadataBase: new URL(getMarketingOrigin()),
  verification: siteVerification(),
  title: {
    template: '%s | Workdeck',
    default: 'Workdeck — 여러 비즈니스 업무를 하나의 워크스페이스로',
  },
}

// 워크덱 자체 문의(문의 관리 덱 「워크덱」 Space 폼). 값이 없는 환경(미리보기 등)은 버튼을 그리지 않는다.
const INQUIRY_FORM_ID = process.env.NEXT_PUBLIC_INQUIRY_FORM_ID

export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col">
      <MarketingHeader />
      <main className="flex-1">{children}</main>
      <MarketingFooter />
      <Analytics />
      <GoogleTag trackCtaClicks />
      {INQUIRY_FORM_ID && (
        <Script
          src={`${getAppOrigin()}/inquiry/embed.js`}
          data-form={INQUIRY_FORM_ID}
          data-mode="launcher"
          data-source="homepage"
          strategy="lazyOnload"
        />
      )}
    </div>
  )
}
