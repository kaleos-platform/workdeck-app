import { requireDeckAccess } from '@/lib/billing/deck-layout-guard'
import { DeckShell } from '@/components/layout/deck-shell'
import { resolveDeckContext } from '@/lib/api-helpers'
import { NAVER_ADS_DECK_ID } from '@/lib/deck-routes'

export default async function NaverAdsLayout({ children }: { children: React.ReactNode }) {
  const { readOnlyNotice } = await requireDeckAccess(NAVER_ADS_DECK_ID)
  const ctx = await resolveDeckContext(NAVER_ADS_DECK_ID)
  const role = 'error' in ctx ? undefined : ctx.role

  return (
    <DeckShell variant="naver-ads" dataDeck="naver-ads" role={role} readOnlyNotice={readOnlyNotice}>
      {children}
    </DeckShell>
  )
}
