import { redirect } from 'next/navigation'
import { resolveDeckContext } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { CompanyProfileForm } from '@/components/hiring-posts/company-profile-form'

// 기업 정보 — 값은 설정 → 회사·브랜드에서 관리하고, 여기서는 요약과 공고 전용 표시 설정만 둔다
export default async function CompanySettingsPage() {
  const resolved = await resolveDeckContext('recruiting')
  if ('error' in resolved) redirect('/my-deck')

  const [profile, latestActive] = await Promise.all([
    prisma.companyProfile.findUnique({
      where: { spaceId: resolved.space.id },
      select: {
        companyName: true,
        homepageUrl: true,
        blogUrl: true,
        instagramUrl: true,
        youtubeUrl: true,
        logoUrl: true,
        showIntro: true,
      },
    }),
    prisma.hiringPosting.findFirst({
      where: { spaceId: resolved.space.id, status: 'ACTIVE' },
      orderBy: { publishedAt: 'desc' },
      select: { uuid: true },
    }),
  ])

  return (
    <CompanyProfileForm
      initialProfile={profile}
      defaultCompanyName={resolved.space.name}
      postingUuid={latestActive?.uuid ?? null}
    />
  )
}
