import { requireDeckAccess } from '@/lib/billing/deck-layout-guard'
import { DeckShell } from '@/components/layout/deck-shell'
import { resolveDeckContext } from '@/lib/api-helpers'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'

export default async function InquiryLayout({ children }: { children: React.ReactNode }) {
  const { readOnlyNotice } = await requireDeckAccess(INQUIRY_DECK_ID)
  const ctx = await resolveDeckContext(INQUIRY_DECK_ID)
  const role = 'error' in ctx ? undefined : ctx.role

  return (
    <DeckShell variant="inquiry" dataDeck="inquiry" role={role} readOnlyNotice={readOnlyNotice}>
      {children}
    </DeckShell>
  )
}
