import { requireDeckAccess } from '@/lib/billing/deck-layout-guard'
import { DeckShell } from '@/components/layout/deck-shell'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'

export default async function InquiryLayout({ children }: { children: React.ReactNode }) {
  const { readOnlyNotice } = await requireDeckAccess(INQUIRY_DECK_ID)

  return (
    <DeckShell variant="inquiry" dataDeck="inquiry" readOnlyNotice={readOnlyNotice}>
      {children}
    </DeckShell>
  )
}
