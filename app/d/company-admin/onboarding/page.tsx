import { redirect } from 'next/navigation'
import { OnboardingWizard } from '@/components/company-admin/onboarding/onboarding-wizard'
import { resolveDeckContext } from '@/lib/api-helpers'
import { hasRole } from '@/lib/auth/roles'
import {
  COMPANY_ADMIN_DECK_ID,
  COMPANY_ADMIN_DOCUMENTS_PATH,
  COMPANY_ADMIN_SETTINGS_PATH,
} from '@/lib/deck-routes'
import { prisma } from '@/lib/prisma'

export default async function CompanyAdminOnboardingPage() {
  const resolved = await resolveDeckContext(COMPANY_ADMIN_DECK_ID)
  if ('error' in resolved) redirect('/my-deck')
  if (!hasRole(resolved.role, 'ADMIN')) redirect(COMPANY_ADMIN_DOCUMENTS_PATH)

  const profile = await prisma.companyLegalProfile.findUnique({
    where: { spaceId: resolved.space.id },
    select: { spaceId: true },
  })
  if (profile) redirect(COMPANY_ADMIN_SETTINGS_PATH)

  return <OnboardingWizard />
}
