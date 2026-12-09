import { redirect } from 'next/navigation'
import { getUser } from '@/hooks/use-user'
import { prisma } from '@/lib/prisma'
import { hasRole } from '@/lib/auth/roles'
import { SETTINGS_COMPANY_PATH } from '@/lib/deck-routes'
import { loadShellContext } from '@/lib/workspace-shell'
import { BRAND_SELECT } from '@/lib/company/profile'
import { CompanyBrandTabs } from '@/components/settings/company/company-brand-tabs'

// 회사·브랜드 — 업무와 무관한 작업 공간 설정. 메일·공고·문의 창에 보이는 회사·브랜드 정보를 관리한다.
export default async function CompanySettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>
}) {
  const user = await getUser()
  if (!user) redirect(`/login?redirectTo=${encodeURIComponent(SETTINGS_COMPANY_PATH)}`)
  const shell = await loadShellContext(user.id)
  if (!shell?.spaceId) redirect('/workspace-setup')

  const { tab } = await searchParams
  const spaceId = shell.spaceId
  const [space, company, brands] = await Promise.all([
    prisma.space.findUnique({ where: { id: spaceId }, select: { name: true } }),
    prisma.companyProfile.findUnique({
      where: { spaceId },
      select: {
        companyName: true,
        intro: true,
        homepageUrl: true,
        blogUrl: true,
        instagramUrl: true,
        youtubeUrl: true,
        logoUrl: true,
        accentColor: true,
        contactEmail: true,
        contactPhone: true,
        address: true,
        businessNumber: true,
      },
    }),
    prisma.brand.findMany({
      where: { spaceId },
      orderBy: { name: 'asc' },
      select: { ...BRAND_SELECT, _count: { select: { products: true, inquiryForms: true } } },
    }),
  ])

  return (
    <div className="space-y-6 p-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight">회사·브랜드</h1>
        <p className="text-sm text-muted-foreground">
          메일·공고·문의 창에 보이는 회사와 브랜드 정보를 한 곳에서 관리합니다.
        </p>
      </header>
      <CompanyBrandTabs
        spaceId={spaceId}
        canEdit={hasRole(shell.role, 'ADMIN')}
        initialTab={tab === 'brands' ? 'brands' : 'company'}
        company={company}
        defaultCompanyName={space?.name ?? ''}
        brands={brands}
      />
    </div>
  )
}
