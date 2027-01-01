import { ApprovalIndicatorProvider } from './approval-indicator-provider'
import Script from 'next/script'
import { appInquiryFormId } from '@/lib/inquiry/app-form'
import { getAppOrigin } from '@/lib/domain'
import { Header } from '@/components/layout/header'
import { cn } from '@/lib/utils'
import { AppLegalFooter } from '@/components/layout/app-legal-footer'
import { Sidebar } from '@/components/layout/sidebar'
import { MobileNavigation } from '@/components/layout/mobile-navigation'
import { ServiceNoticeBanner } from '@/components/layout/service-notice-banner'
import { getActiveServiceNotice } from '@/lib/service-notice'
import { SpaceFetchGuard } from '@/components/layout/space-fetch-guard'
import { resolveSpaceContext } from '@/lib/api-helpers'
import { listActiveDecks } from '@/lib/workspace-shell'
import { listMemberships } from '@/lib/spaces/current-space'
import type { DeckVariant } from '@/lib/deck-meta'
import type { Role } from '@/lib/auth/roles'

type DeckShellProps = {
  variant: DeckVariant
  mode?: 'default' | 'my-deck'
  activeDecks?: Array<{ id: string; name: string }>
  /** sales-content 등 deck-scoped CSS(`[data-deck='...']`)가 필요한 경우 전달 */
  dataDeck?: string
  /** 구독·결제 메뉴 노출 여부 (SpaceMember.role === 'OWNER') */
  isOwner?: boolean
  /** 설정 메뉴 노출 판정용 Space 역할 */
  role?: Role
  /** 쓰기 권한이 없는 Deck 에서 상단에 보이는 조회 전용 안내 */
  readOnlyNotice?: string
  children: React.ReactNode
}

/**
 * 모든 deck이 공유하는 앱 셸.
 * 전체 높이 사이드바(로고 상단) + 우측 컬럼(헤더 + 본문) 구조.
 * 향후 새 deck은 layout에서 이 컴포넌트만 사용하면 동일한 UI가 적용된다.
 */
export async function DeckShell({
  variant,
  mode,
  activeDecks,
  dataDeck,
  isOwner,
  role,
  readOnlyNotice,
  children,
}: DeckShellProps) {
  const ctx = await resolveSpaceContext()
  const inquiryFormId = appInquiryFormId()
  const inquiryEnabled = process.env.NEXT_PUBLIC_APP_INQUIRY_ENABLED === '1' && !!inquiryFormId
  // 사이드바 작업 공간 카드 — 요청 단위 cache 라 해석기와 같은 조회를 공유한다.
  const spaces =
    'error' in ctx
      ? []
      : (await listMemberships(ctx.user.id)).map((m) => ({
          id: m.space.id,
          name: m.space.name,
          role: m.role,
        }))
  const currentSpaceId = 'error' in ctx ? null : ctx.space.id
  const notice = await getActiveServiceNotice()
  // 업무 전환 목록 — 호출자가 넘기지 않으면 직접 조회하고, 실패해도 셸은 그린다.
  let decks = activeDecks
  if (!decks && !('error' in ctx)) {
    try {
      decks = await listActiveDecks(ctx.space.id)
    } catch (e) {
      console.error('[deck-shell] 사용 중인 업무 조회 실패', e)
      decks = []
    }
  }
  const sidebarProps = { variant, mode, activeDecks: decks, isOwner, role, spaces, currentSpaceId }
  // h-dvh — iOS 사파리 100vh 는 하단 주소창 뒤까지 포함해 하단 고정 요소가 가려진다
  return (
    <ApprovalIndicatorProvider
      key={'error' in ctx ? 'anonymous' : [ctx.user.id, ctx.space.id, ctx.role].join(':')}
      enabled={!!currentSpaceId}
      hub={variant === 'workdeck'}
    >
      <div className="flex h-dvh" data-deck={dataDeck}>
        {inquiryEnabled && (
          <Script
            id="workdeck-app-inquiry"
            src={`${getAppOrigin()}/inquiry/embed.js`}
            data-form={inquiryFormId}
            data-mode="api"
            data-source="app"
            strategy="afterInteractive"
          />
        )}
        <SpaceFetchGuard spaceId={currentSpaceId} watchSwitch={spaces.length > 1} />
        {/* 좁은 화면은 사이드바를 숨기고 헤더 왼쪽 메뉴 버튼(시트)으로 연다 */}
        <div className="hidden h-full md:block">
          <Sidebar {...sidebarProps} />
        </div>
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <ServiceNoticeBanner initial={notice} />
          <div className="flex items-center border-b md:block md:border-0">
            <MobileNavigation {...sidebarProps} />
            <div className="min-w-0 flex-1">
              <Header variant={variant} />
            </div>
          </div>
          <main className="flex-1 overflow-y-auto">
            {/* my-deck 셸은 법정 표기 푸터를 짧은 화면에서도 스크롤 영역 바닥에 붙인다 */}
            <div className={cn('p-4 md:p-8', mode === 'my-deck' && 'flex min-h-full flex-col')}>
              {readOnlyNotice && (
                <p className="mb-6 rounded-md border bg-muted/40 px-4 py-2 text-sm text-muted-foreground">
                  {readOnlyNotice}
                </p>
              )}
              {mode === 'my-deck' ? <div className="flex-1">{children}</div> : children}
              {mode === 'my-deck' && <AppLegalFooter />}
            </div>
          </main>
        </div>
      </div>
    </ApprovalIndicatorProvider>
  )
}
