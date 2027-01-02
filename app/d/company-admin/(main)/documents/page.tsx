import { redirect } from 'next/navigation'
import { DocumentsView } from '@/components/company-admin/documents/documents-view'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { resolveDeckContext } from '@/lib/api-helpers'
import { onboardingRedirect } from '@/lib/company-admin/gate'
import { COMPANY_ADMIN_DECK_ID } from '@/lib/deck-routes'
import { prisma } from '@/lib/prisma'

export default async function CompanyAdminDocumentsPage() {
  const resolved = await resolveDeckContext(COMPANY_ADMIN_DECK_ID)
  if ('error' in resolved) redirect('/my-deck')

  const where = { spaceId: resolved.space.id }
  const [profile, company] = await Promise.all([
    prisma.companyLegalProfile.findUnique({ where, select: { spaceId: true } }),
    prisma.companyProfile.findUnique({ where, select: { companyName: true } }),
  ])
  const to = onboardingRedirect(!!profile, resolved.role)
  if (to) redirect(to)

  return (
    <div className="space-y-4">
      {!profile && (
        <Alert>
          <AlertDescription>
            관리자가 아직 회사 유형을 정하지 않았습니다. 서류를 올릴 때 분류는 전체에서 고릅니다.
          </AlertDescription>
        </Alert>
      )}
      <DocumentsView spaceId={resolved.space.id} companyName={company?.companyName ?? null} />
    </div>
  )
}
