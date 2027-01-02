'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useApprovalIndicator } from './approval-indicator-provider'
import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  LayoutDashboard,
  FolderOpen,
  UploadCloud,
  BarChart2,
  BarChart3,
  Play,
  LogOut,
  ChevronDown,
  Inbox,
  Home,
  Settings,
  Package,
  Store,
  Factory,
  Truck,
  Boxes,
  FileText,
  Lightbulb,
  BookOpen,
  ClipboardList,
  Rocket,
  TrendingUp,
  Wallet,
  ListChecks,
  History,
  FolderTree,
  SlidersHorizontal,
  Landmark,
  PanelLeftClose,
  PanelLeftOpen,
  Briefcase,
  Users,
  ShieldCheck,
  type LucideIcon,
  ListX,
  MessageCircle,
  Search,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { useAuth } from '@/hooks/use-auth'
import {
  useCampaignNavigation,
  type NavigationCampaign as Campaign,
} from '@/hooks/use-campaign-navigation'
import { useSidebarCollapsed } from '@/hooks/use-sidebar-collapsed'
import { Separator } from '@/components/ui/separator'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { getLastNDaysRangeKst } from '@/lib/date-range'
import {
  COUPANG_ADS_BASE_PATH,
  COUPANG_ADS_UPLOAD_PATH,
  COUPANG_ADS_ANALYSIS_PATH,
  COUPANG_ADS_NEGATIVE_KEYWORDS_PATH,
  COUPANG_ADS_EXECUTION_PATH,
  COUPANG_ADS_SETTINGS_PATH,
  COUPANG_ADS_INVENTORY_PATH,
  getCoupangAdsCampaignPath,
  SELLER_HUB_BASE_PATH,
  SELLER_HUB_HOME_PATH,
  SELLER_HUB_SALES_ANALYTICS_PATH,
  SELLER_HUB_SETTINGS_PATH,
  SELLER_HUB_PRODUCTS_LIST_PATH,
  SELLER_HUB_BRANDS_PATH,
  SELLER_HUB_PRICING_SIM_PATH,
  SELLER_HUB_LISTINGS_PATH,
  SELLER_HUB_KEYWORDS_PATH,
  SELLER_HUB_KEYWORD_RANKS_PATH,
  SELLER_HUB_PRODUCTION_PATH,
  SELLER_HUB_STOCK_STATUS_PATH,
  SELLER_HUB_MOVEMENTS_PATH,
  SELLER_HUB_LOCATIONS_PATH,
  SELLER_HUB_RECONCILIATION_PATH,
  SELLER_HUB_REORDER_PATH,
  SELLER_HUB_SHIPPING_REGISTRATION_PATH,
  SELLER_HUB_SHIPPING_ORDERS_PATH,
  SELLER_HUB_SHIPPING_CHANNEL_ORDERS_PATH,
  SELLER_HUB_SHIPPING_METHODS_PATH,
  SELLER_HUB_SETTINGS_INTEGRATION_PATH,
  SELLER_HUB_CHANNELS_PATH,
  SALES_CONTENT_HOME_PATH,
  SALES_CONTENT_IDEATION_PATH,
  SALES_CONTENT_CONTENTS_PATH,
  SALES_CONTENT_TEMPLATES_PATH,
  SALES_CONTENT_DEPLOYMENTS_PATH,
  SALES_CONTENT_ANALYTICS_PATH,
  SALES_CONTENT_SETTINGS_PATH,
  FINANCE_DASHBOARD_PATH,
  FINANCE_CASHFLOW_PATH,
  FINANCE_BALANCE_TREND_PATH,
  FINANCE_TRANSACTIONS_PATH,
  FINANCE_UPLOAD_PATH,
  FINANCE_IMPORTS_PATH,
  FINANCE_MAPPING_RULES_PATH,
  FINANCE_ACCOUNTS_PATH,
  FINANCE_BALANCES_PATH,
  RECRUITING_HOME_PATH,
  RECRUITING_POSTINGS_PATH,
  RECRUITING_APPLICATIONS_PATH,
  RECRUITING_SETTINGS_PATH,
  INQUIRY_HOME_PATH,
  INQUIRY_INBOX_PATH,
  INQUIRY_FORMS_PATH,
  INQUIRY_KNOWLEDGE_PATH,
  INQUIRY_SETTINGS_PATH,
  NAVER_ADS_BASE_PATH,
  NAVER_ADS_SEARCH_TERMS_PATH,
  COMPANY_ADMIN_DOCUMENTS_PATH,
  COMPANY_ADMIN_SETTINGS_PATH,
  APPROVALS_PATH,
  SETTINGS_COMPANY_PATH,
  SETTINGS_INTEGRATIONS_PATH,
  SETTINGS_ACCOUNT_PATH,
  SETTINGS_AI_PATH,
  SETTINGS_BILLING_PATH,
  SETTINGS_PAYMENTS_PATH,
  SETTINGS_MEMBERS_PATH,
} from '@/lib/deck-routes'
import { RANK_TRACKING_ENABLED } from '@/components/sh/products/keywords/rank-format'
import { appInquiryFormId } from '@/lib/inquiry/app-form'
import { openWorkdeckInquiry } from '@/lib/inquiry/app-launcher'
import { SpaceSwitcher, type SpaceItem } from './space-switcher'
import { SidebarSection, type SidebarItem } from './sidebar-section'
import { DECK_META, getDeckHref, type DeckVariant } from '@/lib/deck-meta'
import { DeckSwitcher } from './deck-switcher'
import { hasRole, type Role } from '@/lib/auth/roles'

export type SidebarProps = {
  /** 소속 작업 공간 — 상단 카드에서 현재 공간·권한 표시와 전환 */
  spaces?: SpaceItem[]
  currentSpaceId?: string | null
  variant?: DeckVariant
  mode?: 'default' | 'my-deck'
  activeDecks?: Array<{ id: string; name: string }>
  /** 구독·결제 메뉴는 소유자에게만 노출한다 */
  isOwner?: boolean
  role?: Role
  mobile?: boolean
  /** 모바일 시트처럼 메뉴 밖에서 닫아야 하는 컨테이너용 — 업무 전환 후 호출 */
  onNavigate?: () => void
}

const NVB_AD_TYPE = '신규 구매 고객 확보'

// ─── Seller Hub 메뉴 데이터 ───────────────────────────────────────────────────
const SELLER_HUB_PRODUCTS_PREFIX = `${SELLER_HUB_BASE_PATH}/products/`
// /products/ 아래지만 다른 메뉴가 담당하는 화면 — 「상품」 단독 메뉴 강조에서 제외
const SELLER_HUB_PRODUCTS_OTHER_MENUS = new Set([
  'brands',
  'keyword-ranks',
  'keywords',
  'listings',
  'pricing-sim',
  'production',
])

/** 「상품」 단독 메뉴 강조 — 상품 목록·등록·상세(/products/[id]) */
function isSellerHubProductsActive(pathname: string): boolean {
  if (!pathname.startsWith(SELLER_HUB_PRODUCTS_PREFIX)) return false
  const segment = pathname.slice(SELLER_HUB_PRODUCTS_PREFIX.length).split('/')[0]
  return segment !== '' && !SELLER_HUB_PRODUCTS_OTHER_MENUS.has(segment)
}

const SELLER_HUB_SALES_ITEMS: SidebarItem[] = [
  { label: '판매채널 상품', href: SELLER_HUB_LISTINGS_PATH },
  { label: '가격 시뮬레이션', href: SELLER_HUB_PRICING_SIM_PATH },
  { label: '키워드 관리', href: SELLER_HUB_KEYWORDS_PATH },
  ...(RANK_TRACKING_ENABLED ? [{ label: '키워드 순위', href: SELLER_HUB_KEYWORD_RANKS_PATH }] : []),
]

const SELLER_HUB_PRODUCTION_ITEMS: SidebarItem[] = [
  { label: '발주 계획', href: SELLER_HUB_REORDER_PATH },
  { label: '생산 관리', href: SELLER_HUB_PRODUCTION_PATH },
]

const SELLER_HUB_INVENTORY_ITEMS: SidebarItem[] = [
  { label: '재고 현황', href: SELLER_HUB_STOCK_STATUS_PATH },
  { label: '입출고 관리', href: SELLER_HUB_MOVEMENTS_PATH },
  { label: '위치 관리', href: SELLER_HUB_LOCATIONS_PATH },
  { label: '재고 조정', href: SELLER_HUB_RECONCILIATION_PATH },
]

const SELLER_HUB_SHIPPING_ITEMS: SidebarItem[] = [
  { label: '배송 등록', href: SELLER_HUB_SHIPPING_REGISTRATION_PATH },
  { label: '배송 데이터', href: SELLER_HUB_SHIPPING_ORDERS_PATH },
  { label: '채널 주문 대조', href: SELLER_HUB_SHIPPING_CHANNEL_ORDERS_PATH },
  { label: '배송 방식', href: SELLER_HUB_SHIPPING_METHODS_PATH },
]

// "설정" 섹션 — 채널 관리 + 데이터 연동 + 일반 설정을 한 곳으로 통합
const SELLER_HUB_SETTINGS_ITEMS: SidebarItem[] = [
  { label: '채널 관리', href: SELLER_HUB_CHANNELS_PATH },
  { label: '브랜드', href: SELLER_HUB_BRANDS_PATH },
  { label: '데이터 연동', href: SELLER_HUB_SETTINGS_INTEGRATION_PATH },
  { label: '일반 설정', href: SELLER_HUB_SETTINGS_PATH },
]

// ─── Sales Content 평탄 메뉴 데이터 (PR-A: 7항목 재구성) ────────────────────
const SALES_CONTENT_FLAT_ROUTES = [
  { label: '홈', icon: Home, href: SALES_CONTENT_HOME_PATH },
  { label: '아이데이션', icon: Lightbulb, href: SALES_CONTENT_IDEATION_PATH },
  { label: '콘텐츠 관리', icon: ClipboardList, href: SALES_CONTENT_CONTENTS_PATH },
  { label: '배포 내역', icon: Rocket, href: SALES_CONTENT_DEPLOYMENTS_PATH },
  { label: '성과 관리', icon: BarChart3, href: SALES_CONTENT_ANALYTICS_PATH },
  { label: '템플릿 관리', icon: FileText, href: SALES_CONTENT_TEMPLATES_PATH },
  { label: '설정', icon: Settings, href: SALES_CONTENT_SETTINGS_PATH },
]

// ─── 재무 관리 평탄 메뉴 데이터 (5섹션 + 도메인 탭 금지) ───────────────────────
const FINANCE_FLAT_ROUTES = [
  { label: '요약 대시보드', icon: LayoutDashboard, href: FINANCE_DASHBOARD_PATH },
  { label: '잔액 추이', icon: Wallet, href: FINANCE_BALANCE_TREND_PATH },
  { label: '현금흐름 상세', icon: TrendingUp, href: FINANCE_CASHFLOW_PATH },
  { label: '거래 내역', icon: ListChecks, href: FINANCE_TRANSACTIONS_PATH },
  { label: '데이터 등록', icon: UploadCloud, href: FINANCE_UPLOAD_PATH },
  { label: '등록 이력', icon: History, href: FINANCE_IMPORTS_PATH },
  { label: '매핑 규칙 관리', icon: SlidersHorizontal, href: FINANCE_MAPPING_RULES_PATH },
  { label: '계정과목 관리', icon: FolderTree, href: FINANCE_ACCOUNTS_PATH },
  { label: '자산·부채 관리', icon: Landmark, href: FINANCE_BALANCES_PATH },
]

// ─── 모집 관리 섹션 메뉴 (단일 사이드바 + 섹션 그룹, 도메인 탭 금지) ──────────
// 매일 쓰는 메뉴는 섹션 없이 최상위, 가끔 쓰는 설정만 「설정」 섹션으로 묶는다.
const RECRUITING_MAIN_ROUTES = [
  { label: '홈', icon: Home, href: RECRUITING_HOME_PATH },
  { label: '공고 관리', icon: Briefcase, href: RECRUITING_POSTINGS_PATH },
  { label: '지원자', icon: Users, href: RECRUITING_APPLICATIONS_PATH },
  { label: '설정', icon: Settings, href: RECRUITING_SETTINGS_PATH },
]

const COUPANG_MAIN_ROUTES = [
  {
    label: '쿠팡 광고 홈',
    icon: LayoutDashboard,
    href: COUPANG_ADS_BASE_PATH,
  },
  {
    label: '데이터 수집',
    icon: UploadCloud,
    href: COUPANG_ADS_UPLOAD_PATH,
  },
  {
    label: '로켓그로스 재고',
    icon: Package,
    href: COUPANG_ADS_INVENTORY_PATH,
  },
  {
    label: '광고 분석',
    icon: BarChart3,
    href: COUPANG_ADS_ANALYSIS_PATH,
  },
  {
    label: '제외 키워드',
    icon: ListX,
    href: COUPANG_ADS_NEGATIVE_KEYWORDS_PATH,
  },
  {
    label: '실행 관리',
    icon: Play,
    href: COUPANG_ADS_EXECUTION_PATH,
  },
  {
    label: '설정',
    icon: Settings,
    href: COUPANG_ADS_SETTINGS_PATH,
  },
]

/**
 * 펼침/접힘 두 상태를 모두 처리하는 네비게이션 링크.
 * 접힘 시 아이콘만 표시하고 hover 툴팁으로 라벨을 노출한다.
 */
function RailLink({
  href,
  icon: Icon,
  label,
  isActive,
  collapsed,
  size = 'md',
  badgeCount,
}: {
  href: string
  icon: LucideIcon
  label: string
  isActive: boolean
  collapsed: boolean
  size?: 'md' | 'sm'
  /** 우측(펼침) / 우상단(접힘)에 표시할 카운트 배지 — 0 이하면 표시 안 함 */
  badgeCount?: number
}) {
  const hasBadge = typeof badgeCount === 'number' && badgeCount > 0

  if (collapsed) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            href={href}
            prefetch={href === COUPANG_ADS_BASE_PATH ? true : undefined}
            aria-label={label}
            className={cn(
              'group relative flex w-full cursor-pointer items-center justify-center rounded-lg p-3 transition hover:bg-white/10 hover:text-white',
              isActive ? 'bg-white/10 text-white' : 'text-zinc-400'
            )}
          >
            <Icon className="h-5 w-5 flex-shrink-0" />
            {hasBadge && (
              <span className="absolute top-1 right-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[9px] font-semibold text-white">
                {badgeCount > 99 ? '99+' : badgeCount}
              </span>
            )}
          </Link>
        </TooltipTrigger>
        <TooltipContent side="right">
          {label}
          {hasBadge ? ` (${badgeCount})` : ''}
        </TooltipContent>
      </Tooltip>
    )
  }

  return (
    <Link
      href={href}
      prefetch={href === COUPANG_ADS_BASE_PATH ? true : undefined}
      className={cn(
        'group flex w-full cursor-pointer items-center justify-start rounded-lg text-sm font-medium transition hover:bg-white/10 hover:text-white',
        size === 'sm' ? 'px-2 py-2' : 'p-3',
        isActive ? 'bg-white/10 text-white' : 'text-zinc-400'
      )}
    >
      <Icon className={cn('flex-shrink-0', size === 'sm' ? 'mr-2.5 h-4 w-4' : 'mr-3 h-5 w-5')} />
      <span className="truncate">{label}</span>
      {hasBadge && (
        <span className="ml-auto inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1.5 text-[10px] font-semibold text-white">
          {badgeCount > 99 ? '99+' : badgeCount}
        </span>
      )}
    </Link>
  )
}

export function Sidebar({
  spaces = [],
  currentSpaceId = null,
  variant = 'workdeck',
  mode = 'default',
  activeDecks = [],
  isOwner = false,
  role,
  mobile = false,
  onNavigate,
}: SidebarProps) {
  const pathname = usePathname()
  const { signOut } = useAuth()
  // AI 설정·구성원은 ADMIN 이상(서버 기준). 역할을 모르면(레이아웃이 안 넘김) 숨기지 않는다.
  const canAdmin = role ? hasRole(role, 'ADMIN') : true
  const { collapsed: desktopCollapsed, toggle, expand, mounted } = useSidebarCollapsed()
  const collapsed = mobile ? false : desktopCollapsed
  const [collapsedAdTypes, setCollapsedAdTypes] = useState<Set<string>>(new Set())
  // 문의 스위치가 꺼진 환경에서는 「의견 남기기」 자체를 숨긴다(예전 의견 창은 철거됨).
  const inquiryEnabled = process.env.NEXT_PUBLIC_APP_INQUIRY_ENABLED === '1' && !!appInquiryFormId()
  const approvals = useApprovalIndicator()
  const isWorkdeckSidebar = variant === 'workdeck'
  const isCoupangSidebar = variant === 'coupang-ads'
  const campaigns = useCampaignNavigation(isCoupangSidebar)
  const isSellerHubSidebar = variant === 'seller-hub'
  const isSalesContentSidebar = variant === 'sales-content'
  const isFinanceSidebar = variant === 'finance'
  const isRecruitingSidebar = variant === 'recruiting'
  const isInquirySidebar = variant === 'inquiry'
  const isNaverAdsSidebar = variant === 'naver-ads'
  const isCompanyAdminSidebar = variant === 'company-admin'
  const isMyDeckMode = mode === 'my-deck'
  const meta = DECK_META[variant]
  const BrandIcon = meta.icon

  const groupedCampaigns = useMemo(() => {
    const grouped = campaigns.reduce<Record<string, Campaign[]>>((acc, campaign) => {
      const normalizedTypes =
        campaign.adTypes.length > 0
          ? campaign.adTypes.map((type) => type.trim() || '기타')
          : ['기타']

      const uniqueTypes = Array.from(new Set(normalizedTypes))
      uniqueTypes.forEach((adType) => {
        if (!acc[adType]) {
          acc[adType] = []
        }
        acc[adType].push(campaign)
      })

      return acc
    }, {})

    return Object.entries(grouped)
      .map(([adType, items]) => ({
        adType,
        items: items
          .slice()
          .sort((a, b) => (a.displayName || a.name).localeCompare(b.displayName || b.name, 'ko')),
      }))
      .sort((a, b) => a.adType.localeCompare(b.adType, 'ko'))
  }, [campaigns])

  const toggleAdType = (adType: string) => {
    setCollapsedAdTypes((prev) => {
      const next = new Set(prev)
      if (next.has(adType)) {
        next.delete(adType)
      } else {
        next.add(adType)
      }
      return next
    })
  }

  function buildCampaignHref(campaign: Campaign): string {
    const basePath = getCoupangAdsCampaignPath(campaign.id)
    const isNvbCampaign = campaign.adTypes.some((type) => type.trim() === NVB_AD_TYPE)
    if (!isNvbCampaign) return basePath

    const { from, to } = getLastNDaysRangeKst(14)
    const query = new URLSearchParams({ from, to })
    return `${basePath}?${query.toString()}`
  }

  const workdeckSettingsItems: SidebarItem[] = [
    { label: '외부 서비스 연결', href: SETTINGS_INTEGRATIONS_PATH },
    { label: '회사·브랜드', href: SETTINGS_COMPANY_PATH },
    { label: '계정 설정', href: SETTINGS_ACCOUNT_PATH },
    ...(canAdmin
      ? [
          { label: 'AI 설정', href: SETTINGS_AI_PATH },
          { label: '팀원 초대·관리', href: SETTINGS_MEMBERS_PATH },
        ]
      : []),
    ...(isOwner
      ? [
          { label: '업무 구독', href: SETTINGS_BILLING_PATH },
          { label: '결제 수단·내역', href: SETTINGS_PAYMENTS_PATH },
        ]
      : []),
  ]

  const expandedWidth = isSalesContentSidebar ? 'w-56' : 'w-64'

  return (
    <div
      className={cn(
        'flex h-full flex-shrink-0 flex-col bg-slate-900 py-4 text-white ease-out',
        // 마운트 후에만 transition 적용 — 저장된 접힘 상태 복원 시 width 튐 방지
        mounted && 'transition-[width] duration-200',
        mobile ? 'w-full' : collapsed ? 'w-16' : expandedWidth
      )}
    >
      <div className={cn('shrink-0 border-b border-white/5 pb-3', collapsed ? 'px-2' : 'px-3')}>
        {!isWorkdeckSidebar && (
          <SpaceSwitcher
            variant="compact"
            spaces={spaces}
            currentSpaceId={currentSpaceId}
            collapsed={collapsed}
          />
        )}
        <div
          className={cn(
            'flex items-center',
            collapsed ? 'flex-col gap-1' : 'justify-between gap-2'
          )}
        >
          {isWorkdeckSidebar ? (
            !collapsed && (
              <Link
                href={meta.href}
                prefetch={meta.href === COUPANG_ADS_BASE_PATH ? true : undefined}
                aria-label={`${meta.name} 홈으로 이동`}
                className="flex min-w-0 items-center gap-2"
              >
                <div
                  className={cn(
                    'flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md bg-gradient-to-br',
                    meta.gradient
                  )}
                >
                  <BrandIcon className="h-5 w-5 text-white" />
                </div>
                <span className="truncate text-sm leading-tight font-bold text-white">
                  {meta.name}
                </span>
              </Link>
            )
          ) : (
            <DeckSwitcher
              variant={variant}
              decks={activeDecks}
              collapsed={collapsed}
              mobile={mobile}
              onNavigate={onNavigate}
            />
          )}
          {!mobile && (
            <button
              type="button"
              onClick={toggle}
              aria-label={collapsed ? '사이드바 펼치기' : '사이드바 접기'}
              aria-expanded={!collapsed}
              className={cn(
                'flex shrink-0 items-center justify-center rounded-md text-zinc-400 transition hover:bg-white/10 hover:text-white',
                collapsed && !isWorkdeckSidebar ? 'size-11' : 'size-8'
              )}
            >
              {collapsed ? (
                <PanelLeftOpen className="size-5" />
              ) : (
                <PanelLeftClose className="size-5" />
              )}
            </button>
          )}
        </div>
      </div>

      {isWorkdeckSidebar && (
        <SpaceSwitcher spaces={spaces} currentSpaceId={currentSpaceId} collapsed={collapsed} />
      )}

      <div
        className={cn(
          'min-h-0 flex-1 overflow-x-hidden overflow-y-auto py-2',
          collapsed ? 'px-2' : 'px-3'
        )}
      >
        {isWorkdeckSidebar && (
          <>
            <div className="mb-2 space-y-1">
              <RailLink
                href="/my-deck"
                icon={Home}
                label="홈"
                isActive={pathname === '/my-deck'}
                collapsed={collapsed}
              />
              {approvals.status !== 'hidden' && (
                <RailLink
                  href={APPROVALS_PATH}
                  icon={ShieldCheck}
                  label="AI 요청 승인"
                  isActive={
                    pathname === APPROVALS_PATH || pathname.startsWith(`${APPROVALS_PATH}/`)
                  }
                  collapsed={collapsed}
                  badgeCount={approvals.data?.total}
                />
              )}
            </div>

            {!collapsed && (
              <>
                <Separator className="mb-3 bg-white/10" />
                <section className="rounded-xl bg-white/[0.02] px-3 py-3">
                  <div className="mb-3 px-1">
                    <p className="text-xs font-semibold text-zinc-200">사용 중인 업무</p>
                    <p className="mt-1 text-[11px] text-zinc-400">빠르게 진입하기</p>
                  </div>
                  {isMyDeckMode && activeDecks.length > 0 ? (
                    <div className="space-y-1">
                      {activeDecks.map((deck) => {
                        const href = getDeckHref(deck.id)
                        const isDeckActive = pathname === href || pathname.startsWith(`${href}/`)

                        return (
                          <Link
                            key={deck.id}
                            href={href}
                            className={cn(
                              'group flex w-full cursor-pointer items-center justify-start truncate rounded-md px-3 py-2 text-sm font-medium transition hover:bg-white/10 hover:text-white',
                              isDeckActive ? 'bg-white/10 text-white' : 'text-zinc-400'
                            )}
                          >
                            <span className="mr-2 h-1.5 w-1.5 flex-shrink-0 rounded-full bg-zinc-600" />
                            <span className="truncate">{deck.name}</span>
                          </Link>
                        )
                      })}
                    </div>
                  ) : (
                    <p className="rounded-md px-1 py-2 text-xs text-zinc-400">
                      사용 중인 업무가 없습니다
                    </p>
                  )}
                </section>
              </>
            )}

            <div className="mt-3">
              <SidebarSection
                label="설정"
                icon={Settings}
                items={workdeckSettingsItems}
                collapsed={collapsed}
                onExpand={expand}
              />
            </div>
          </>
        )}

        {isSellerHubSidebar && (
          <div className="space-y-2">
            {/* 홈 */}
            <RailLink
              href={SELLER_HUB_HOME_PATH}
              icon={Home}
              label="홈"
              isActive={pathname === SELLER_HUB_HOME_PATH}
              collapsed={collapsed}
            />
            {/* 판매분석 */}
            <RailLink
              href={SELLER_HUB_SALES_ANALYTICS_PATH}
              icon={BarChart3}
              label="판매분석"
              isActive={pathname === SELLER_HUB_SALES_ANALYTICS_PATH}
              collapsed={collapsed}
            />
            {/* 섹션 그룹 */}
            <RailLink
              href={SELLER_HUB_PRODUCTS_LIST_PATH}
              icon={Package}
              label="상품"
              isActive={isSellerHubProductsActive(pathname)}
              collapsed={collapsed}
            />
            <SidebarSection
              label="판매"
              icon={Store}
              items={SELLER_HUB_SALES_ITEMS}
              collapsed={collapsed}
              onExpand={expand}
            />
            <SidebarSection
              label="생산"
              icon={Factory}
              items={SELLER_HUB_PRODUCTION_ITEMS}
              collapsed={collapsed}
              onExpand={expand}
            />
            <SidebarSection
              label="재고"
              icon={Boxes}
              items={SELLER_HUB_INVENTORY_ITEMS}
              collapsed={collapsed}
              onExpand={expand}
            />
            <SidebarSection
              label="배송"
              icon={Truck}
              items={SELLER_HUB_SHIPPING_ITEMS}
              collapsed={collapsed}
              onExpand={expand}
            />
            {/* 설정 섹션 — 채널 관리 + 일반 설정 통합 */}
            <SidebarSection
              label="설정"
              icon={Settings}
              items={SELLER_HUB_SETTINGS_ITEMS}
              collapsed={collapsed}
              onExpand={expand}
            />
          </div>
        )}

        {isSalesContentSidebar && (
          <div className="space-y-0.5">
            {SALES_CONTENT_FLAT_ROUTES.map((route) => {
              // 설정 항목: /settings/* 또는 기존 /channels, /rules 에서도 active
              const isSettingsRoute = route.href === SALES_CONTENT_SETTINGS_PATH
              const isActive = isSettingsRoute
                ? pathname.startsWith(SALES_CONTENT_SETTINGS_PATH)
                : route.href === SALES_CONTENT_HOME_PATH
                  ? pathname === route.href
                  : pathname === route.href || pathname.startsWith(`${route.href}/`)
              return (
                <RailLink
                  key={route.href}
                  href={route.href}
                  icon={route.icon}
                  label={route.label}
                  isActive={isActive}
                  collapsed={collapsed}
                  size="sm"
                />
              )
            })}
          </div>
        )}

        {isFinanceSidebar && (
          <div className="space-y-0.5">
            {FINANCE_FLAT_ROUTES.map((route) => {
              const isHomeRoute = route.href === FINANCE_DASHBOARD_PATH
              const isActive = isHomeRoute
                ? pathname === route.href
                : pathname === route.href || pathname.startsWith(`${route.href}/`)
              return (
                <RailLink
                  key={route.href}
                  href={route.href}
                  icon={route.icon}
                  label={route.label}
                  isActive={isActive}
                  collapsed={collapsed}
                  size="sm"
                />
              )
            })}
          </div>
        )}

        {isRecruitingSidebar && (
          <div className="space-y-2">
            <div className="space-y-0.5">
              {RECRUITING_MAIN_ROUTES.map((route) => {
                const isHomeRoute = route.href === RECRUITING_HOME_PATH
                const isActive = isHomeRoute
                  ? pathname === route.href
                  : pathname === route.href || pathname.startsWith(`${route.href}/`)
                return (
                  <RailLink
                    key={route.href}
                    href={route.href}
                    icon={route.icon}
                    label={route.label}
                    isActive={isActive}
                    collapsed={collapsed}
                    size="sm"
                  />
                )
              })}
            </div>
          </div>
        )}

        {isInquirySidebar && (
          <div className="space-y-1">
            {!collapsed && (
              <p className="px-3 pt-1 text-[11px] font-semibold tracking-wide text-zinc-400">
                문의 관리
              </p>
            )}
            <div className="space-y-0.5">
              <RailLink
                href={INQUIRY_HOME_PATH}
                icon={LayoutDashboard}
                label="현황"
                isActive={pathname === INQUIRY_HOME_PATH}
                collapsed={collapsed}
                size="sm"
              />
              <RailLink
                href={INQUIRY_INBOX_PATH}
                icon={Inbox}
                label="문의함"
                isActive={
                  pathname.startsWith(INQUIRY_INBOX_PATH) || pathname.startsWith('/d/inquiry/c/')
                }
                collapsed={collapsed}
                size="sm"
              />
              {canAdmin && (
                <RailLink
                  href={INQUIRY_FORMS_PATH}
                  icon={ClipboardList}
                  label="폼 관리"
                  isActive={
                    pathname === INQUIRY_FORMS_PATH || pathname.startsWith(`${INQUIRY_FORMS_PATH}/`)
                  }
                  collapsed={collapsed}
                  size="sm"
                />
              )}
              {canAdmin && (
                <RailLink
                  href={INQUIRY_KNOWLEDGE_PATH}
                  icon={BookOpen}
                  label="응대 지식"
                  isActive={
                    pathname === INQUIRY_KNOWLEDGE_PATH ||
                    pathname.startsWith(`${INQUIRY_KNOWLEDGE_PATH}/`)
                  }
                  collapsed={collapsed}
                  size="sm"
                />
              )}
              {canAdmin && (
                <RailLink
                  href={INQUIRY_SETTINGS_PATH}
                  icon={SlidersHorizontal}
                  label="응대 설정"
                  isActive={
                    pathname === INQUIRY_SETTINGS_PATH ||
                    pathname.startsWith(`${INQUIRY_SETTINGS_PATH}/`)
                  }
                  collapsed={collapsed}
                  size="sm"
                />
              )}
            </div>
          </div>
        )}

        {isNaverAdsSidebar && (
          <div className="space-y-1">
            {!collapsed && (
              <p className="px-3 pt-1 text-[11px] font-semibold tracking-wide text-zinc-400">
                네이버 광고 관리
              </p>
            )}
            <div className="space-y-0.5">
              <RailLink
                href={NAVER_ADS_BASE_PATH}
                icon={LayoutDashboard}
                label="개요"
                isActive={pathname === NAVER_ADS_BASE_PATH}
                collapsed={collapsed}
                size="sm"
              />
              <RailLink
                href={NAVER_ADS_SEARCH_TERMS_PATH}
                icon={Search}
                label="검색어 성과"
                isActive={pathname.startsWith(NAVER_ADS_SEARCH_TERMS_PATH)}
                collapsed={collapsed}
                size="sm"
              />
            </div>
          </div>
        )}

        {isCompanyAdminSidebar && (
          <div className="space-y-1">
            {!collapsed && (
              <p className="px-3 pt-1 text-[11px] font-semibold tracking-wide text-zinc-400">
                회사 관리
              </p>
            )}
            <div className="space-y-0.5">
              <RailLink
                href={COMPANY_ADMIN_DOCUMENTS_PATH}
                icon={FolderOpen}
                label="서류함"
                isActive={
                  pathname === COMPANY_ADMIN_DOCUMENTS_PATH ||
                  pathname.startsWith(`${COMPANY_ADMIN_DOCUMENTS_PATH}/`)
                }
                collapsed={collapsed}
                size="sm"
              />
              <RailLink
                href={COMPANY_ADMIN_SETTINGS_PATH}
                icon={SlidersHorizontal}
                label="설정"
                isActive={
                  pathname === COMPANY_ADMIN_SETTINGS_PATH ||
                  pathname.startsWith(`${COMPANY_ADMIN_SETTINGS_PATH}/`)
                }
                collapsed={collapsed}
                size="sm"
              />
            </div>
          </div>
        )}

        {isCoupangSidebar && (
          <>
            <div className="space-y-1">
              {COUPANG_MAIN_ROUTES.map((route) => {
                const isHomeRoute = route.href === COUPANG_ADS_BASE_PATH
                const isActive = isHomeRoute
                  ? pathname === route.href
                  : pathname === route.href || pathname.startsWith(`${route.href}/`)
                return (
                  <RailLink
                    key={route.href}
                    href={route.href}
                    icon={route.icon}
                    label={route.label}
                    isActive={isActive}
                    collapsed={collapsed}
                  />
                )
              })}
            </div>

            {!collapsed && (
              <>
                <Separator className="my-4 bg-white/10" />

                <section className="rounded-xl bg-white/[0.02] px-3 py-3">
                  <div className="mb-3 px-1">
                    <div className="flex items-center gap-2">
                      <BarChart2 className="h-4 w-4 text-zinc-300" />
                      <span className="text-xs font-semibold tracking-wide text-zinc-200 uppercase">
                        캠페인
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-zinc-400">광고 유형별 캠페인 관리</p>
                  </div>

                  <div className="space-y-3">
                    {groupedCampaigns.length === 0 ? (
                      <p className="rounded-md px-1 py-2 text-xs text-zinc-400">
                        업로드된 캠페인이 없습니다
                      </p>
                    ) : (
                      groupedCampaigns.map(({ adType, items }) => {
                        const isOpen = !collapsedAdTypes.has(adType)
                        const contentId = `ad-type-${encodeURIComponent(adType)}`

                        return (
                          <div key={adType} className="rounded-md bg-black/10 px-1 py-1">
                            <button
                              type="button"
                              onClick={() => toggleAdType(adType)}
                              aria-expanded={isOpen}
                              aria-controls={contentId}
                              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition hover:bg-white/5"
                            >
                              <div className="min-w-0">
                                <p className="truncate text-[11px] font-semibold tracking-wide text-zinc-300 uppercase">
                                  {adType}
                                </p>
                              </div>
                              <div className="flex items-center gap-2">
                                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-white/10 px-1.5 text-[10px] font-semibold text-zinc-300">
                                  {items.length}
                                </span>
                                <ChevronDown
                                  className={cn(
                                    'h-4 w-4 text-zinc-500 transition-transform',
                                    isOpen && 'rotate-180'
                                  )}
                                />
                              </div>
                            </button>

                            {isOpen && (
                              <div id={contentId} className="mx-1 mb-1 pl-2">
                                <div className="space-y-1 pt-1">
                                  {items.map((campaign) => {
                                    const campaignPath = getCoupangAdsCampaignPath(campaign.id)
                                    const isCampaignActive =
                                      pathname === campaignPath ||
                                      pathname.startsWith(`${campaignPath}/`)

                                    return (
                                      <Link
                                        key={`${adType}-${campaign.id}`}
                                        href={buildCampaignHref(campaign)}
                                        className={cn(
                                          'group flex w-full cursor-pointer items-center justify-start truncate rounded-md px-2 py-2 text-sm font-medium transition hover:bg-white/10 hover:text-white',
                                          isCampaignActive
                                            ? 'bg-white/10 text-white'
                                            : 'text-zinc-400'
                                        )}
                                      >
                                        <span className="mr-2 h-1.5 w-1.5 flex-shrink-0 rounded-full bg-zinc-600" />
                                        <span className="truncate">
                                          {campaign.displayName || campaign.name}
                                        </span>
                                      </Link>
                                    )
                                  })}
                                </div>
                              </div>
                            )}
                          </div>
                        )
                      })
                    )}
                  </div>
                </section>
              </>
            )}
          </>
        )}
      </div>

      <div
        className={cn('flex-shrink-0 border-t border-white/5 py-2', collapsed ? 'px-2' : 'px-3')}
      >
        {collapsed ? (
          <>
            {inquiryEnabled && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="w-full text-zinc-400 hover:bg-white/10 hover:text-white"
                    onClick={openWorkdeckInquiry}
                    data-close-nav
                    aria-label="의견 남기기"
                  >
                    <MessageCircle className="h-5 w-5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="right">의견 남기기</TooltipContent>
              </Tooltip>
            )}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="w-full text-zinc-400 hover:bg-white/10 hover:text-white"
                  onClick={signOut}
                  aria-label="로그아웃"
                >
                  <LogOut className="h-5 w-5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">로그아웃</TooltipContent>
            </Tooltip>
          </>
        ) : (
          <>
            {inquiryEnabled && (
              <Button
                variant="ghost"
                className="w-full justify-start text-zinc-400 hover:bg-white/10 hover:text-white"
                onClick={openWorkdeckInquiry}
                data-close-nav
              >
                <MessageCircle className="mr-3 h-5 w-5" />
                의견 남기기
              </Button>
            )}
            <Button
              variant="ghost"
              className="w-full justify-start text-zinc-400 hover:bg-white/10 hover:text-white"
              onClick={signOut}
            >
              <LogOut className="mr-3 h-5 w-5" />
              로그아웃
            </Button>
          </>
        )}
      </div>
    </div>
  )
}
