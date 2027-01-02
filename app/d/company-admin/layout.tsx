import { requireDeckAccess } from '@/lib/billing/deck-layout-guard'
import { COMPANY_ADMIN_DECK_ID } from '@/lib/deck-routes'

// 가드만 — 셸은 (main) 과 onboarding 이 각자 가진다(온보딩은 사이드바 없음).
export default async function CompanyAdminLayout({ children }: { children: React.ReactNode }) {
  await requireDeckAccess(COMPANY_ADMIN_DECK_ID)
  return children
}
