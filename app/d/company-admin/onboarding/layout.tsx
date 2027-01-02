import Link from 'next/link'
import { SpaceFetchGuard } from '@/components/layout/space-fetch-guard'
import { resolveSpaceContext } from '@/lib/api-helpers'

export default async function CompanyAdminOnboardingLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const ctx = await resolveSpaceContext()
  return (
    <div className="flex h-dvh flex-col">
      {/* DeckShell 밖이라 직접 건다 — 다른 탭에서 공간을 바꾼 뒤의 저장을 API 가 409 로 막는다 */}
      <SpaceFetchGuard spaceId={'error' in ctx ? null : ctx.space.id} />
      <header className="flex items-center gap-3 border-b px-4 py-2 md:px-6">
        {/* 서류함은 프로필이 없으면 다시 온보딩으로 보내므로 내 워크덱으로 나간다 */}
        <Link href="/my-deck" className="inline-flex min-h-11 items-center font-semibold">
          워크덱
        </Link>
        <span className="text-sm font-medium text-muted-foreground">회사 관리 시작하기</span>
      </header>
      <main className="flex-1 overflow-y-auto p-4 md:p-8">{children}</main>
    </div>
  )
}
