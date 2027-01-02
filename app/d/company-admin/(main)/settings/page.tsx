import { redirect } from 'next/navigation'
import { CompanyTypeForm } from '@/components/company-admin/settings/company-type-form'
import { resolveDeckContext } from '@/lib/api-helpers'
import { hasRole } from '@/lib/auth/roles'
import { COMPANY_ADMIN_DECK_ID } from '@/lib/deck-routes'
import { prisma } from '@/lib/prisma'

export default async function CompanyAdminSettingsPage() {
  const resolved = await resolveDeckContext(COMPANY_ADMIN_DECK_ID)
  if ('error' in resolved) redirect('/my-deck')

  const where = { spaceId: resolved.space.id }
  const [profile, company] = await Promise.all([
    prisma.companyLegalProfile.findUnique({ where }),
    prisma.companyProfile.findUnique({
      where,
      select: { companyName: true, businessNumber: true },
    }),
  ])

  return (
    <CompanyTypeForm
      initialProfile={profile}
      company={company && { name: company.companyName, businessNumber: company.businessNumber }}
      canEdit={hasRole(resolved.role, 'ADMIN')}
    />
  )
}
