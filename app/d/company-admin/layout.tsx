import { requireDeckAccess } from '@/lib/billing/deck-layout-guard'
import { DeckShell } from '@/components/layout/deck-shell'
import { resolveDeckContext } from '@/lib/api-helpers'
import { COMPANY_ADMIN_DECK_ID } from '@/lib/deck-routes'

export default async function CompanyAdminLayout({ children }: { children: React.ReactNode }) {
  const { readOnlyNotice } = await requireDeckAccess(COMPANY_ADMIN_DECK_ID)
  const ctx = await resolveDeckContext(COMPANY_ADMIN_DECK_ID)
  const role = 'error' in ctx ? undefined : ctx.role

  return (
    <DeckShell
      variant="company-admin"
      dataDeck="company-admin"
      role={role}
      readOnlyNotice={readOnlyNotice}
    >
      {children}
    </DeckShell>
  )
}
