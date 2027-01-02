export const COUPANG_ADS_DECK_ID = 'coupang-ads'
export const COUPANG_ADS_BASE_PATH = '/d/coupang-ads'
export const COUPANG_ADS_UPLOAD_PATH = `${COUPANG_ADS_BASE_PATH}/upload`
export const COUPANG_ADS_ANALYSIS_PATH = `${COUPANG_ADS_BASE_PATH}/analysis`
export const COUPANG_ADS_NEGATIVE_KEYWORDS_PATH = `${COUPANG_ADS_BASE_PATH}/negative-keywords`
export const COUPANG_ADS_EXECUTION_PATH = `${COUPANG_ADS_BASE_PATH}/execution`
export const COUPANG_ADS_SETTINGS_PATH = `${COUPANG_ADS_BASE_PATH}/settings`
export const COUPANG_ADS_INVENTORY_PATH = `${COUPANG_ADS_BASE_PATH}/inventory`

export function getCoupangAdsCampaignPath(campaignId: string): string {
  return `${COUPANG_ADS_BASE_PATH}/campaigns/${campaignId}`
}

// ─── Seller Hub ───────────────────────────────────────────────────────────────
export const SELLER_HUB_DECK_ID = 'seller-hub'
export const SELLER_HUB_BASE_PATH = '/d/seller-ops'
export const SELLER_HUB_HOME_PATH = `${SELLER_HUB_BASE_PATH}/home`
export const SELLER_HUB_SALES_ANALYTICS_PATH = `${SELLER_HUB_BASE_PATH}/sales-analytics`
export const SELLER_HUB_SETTINGS_PATH = `${SELLER_HUB_BASE_PATH}/settings`

// 상품 섹션
export const SELLER_HUB_PRODUCTS_LIST_PATH = `${SELLER_HUB_BASE_PATH}/products/list`
export const SELLER_HUB_PRODUCT_NEW_PATH = `${SELLER_HUB_BASE_PATH}/products/new`
export const SELLER_HUB_BRANDS_PATH = `${SELLER_HUB_BASE_PATH}/settings/brands`
export const SELLER_HUB_PRICING_SIM_PATH = `${SELLER_HUB_BASE_PATH}/products/pricing-sim`
export const SELLER_HUB_PRICING_SIM_NEW_PATH = `${SELLER_HUB_PRICING_SIM_PATH}/new`
/** 신규(미등록) 상품 직접 입력 시뮬레이션 생성 */
export const SELLER_HUB_PRICING_SIM_NEW_PRODUCT_PATH = `${SELLER_HUB_PRICING_SIM_NEW_PATH}?mode=new`
export function getSellerHubPricingScenarioPath(id: string) {
  return `${SELLER_HUB_PRICING_SIM_PATH}/${id}`
}
export const SELLER_HUB_LISTINGS_PATH = `${SELLER_HUB_BASE_PATH}/products/listings`
export const SELLER_HUB_LISTING_NEW_PATH = `${SELLER_HUB_BASE_PATH}/products/listings/new`
export const SELLER_HUB_COUPANG_MATCHING_PATH = `${SELLER_HUB_BASE_PATH}/products/listings/coupang-matching`
export const SELLER_HUB_KEYWORDS_PATH = `${SELLER_HUB_BASE_PATH}/products/keywords`
export const SELLER_HUB_KEYWORD_RANKS_PATH = `${SELLER_HUB_BASE_PATH}/products/keyword-ranks`
/** 상품명 작성 SOP 위저드 (가이드 §22) */
export const SELLER_HUB_NAMING_SOP_PATH = `${SELLER_HUB_BASE_PATH}/products/listings/naming-sop`
/** listingId 를 주면 해당 판매채널 상품의 상품명·검색어를 이어서 편집한다. */
export function getSellerHubNamingSopPath(listingId?: string | null) {
  return listingId
    ? `${SELLER_HUB_NAMING_SOP_PATH}?listingId=${encodeURIComponent(listingId)}`
    : SELLER_HUB_NAMING_SOP_PATH
}
export const SELLER_HUB_PRODUCTION_PATH = `${SELLER_HUB_BASE_PATH}/products/production`
export function getSellerHubProductPath(id: string) {
  return `${SELLER_HUB_BASE_PATH}/products/${id}`
}
/** AI 상품정보 추출 딥링크 — 상품 상세 다이얼로그를 초기 오픈 상태로 진입한다 */
export function getSellerHubProductExtractPath(id: string) {
  return `${SELLER_HUB_BASE_PATH}/products/${id}/extract`
}
export function getSellerHubListingPath(id: string) {
  return `${SELLER_HUB_BASE_PATH}/products/listings/${id}`
}
export function getSellerHubChannelProductPath(channelProductId: string) {
  return `${SELLER_HUB_BASE_PATH}/products/listings/groups/${channelProductId}`
}

// 재고 섹션
export const SELLER_HUB_STOCK_STATUS_PATH = `${SELLER_HUB_BASE_PATH}/inventory/stock-status`
export const SELLER_HUB_MOVEMENTS_PATH = `${SELLER_HUB_BASE_PATH}/inventory/movements`
export const SELLER_HUB_LOCATIONS_PATH = `${SELLER_HUB_BASE_PATH}/inventory/locations`
export const SELLER_HUB_RECONCILIATION_PATH = `${SELLER_HUB_BASE_PATH}/inventory/reconciliation`
export const SELLER_HUB_REORDER_PATH = `${SELLER_HUB_BASE_PATH}/inventory/reorder`

// 배송 섹션
export const SELLER_HUB_SHIPPING_REGISTRATION_PATH = `${SELLER_HUB_BASE_PATH}/shipping/registration`
export const SELLER_HUB_SHIPPING_ORDERS_PATH = `${SELLER_HUB_BASE_PATH}/shipping/orders`
export const SELLER_HUB_SHIPPING_CHANNEL_ORDERS_PATH = `${SELLER_HUB_BASE_PATH}/shipping/channel-orders`
export const SELLER_HUB_SHIPPING_METHODS_PATH = `${SELLER_HUB_BASE_PATH}/shipping/methods`

// 설정 섹션 — 데이터 연동 (다른 Deck·외부 데이터 연동 설정 허브)
export const SELLER_HUB_SETTINGS_INTEGRATION_PATH = `${SELLER_HUB_BASE_PATH}/settings/integration`
/** @deprecated `SELLER_HUB_SETTINGS_INTEGRATION_PATH` 사용. 구 URL 리다이렉트 호환용으로만 유지. */
export const SELLER_HUB_SHIPPING_INTEGRATION_PATH = `${SELLER_HUB_BASE_PATH}/shipping/integration`

// 채널 섹션
export const SELLER_HUB_CHANNELS_PATH = `${SELLER_HUB_BASE_PATH}/channels`

// ─── Sales Content (B2B 마케팅) ───────────────────────────────────────────────
export const SALES_CONTENT_DECK_ID = 'sales-content'
export const SALES_CONTENT_BASE_PATH = '/d/sales-content'
export const SALES_CONTENT_HOME_PATH = `${SALES_CONTENT_BASE_PATH}/home`
export const SALES_CONTENT_ONBOARDING_PATH = `${SALES_CONTENT_BASE_PATH}/onboarding`

// 정보 세팅 섹션
export const SALES_CONTENT_PRODUCTS_PATH = `${SALES_CONTENT_BASE_PATH}/settings/products`
export const SALES_CONTENT_PERSONAS_PATH = `${SALES_CONTENT_BASE_PATH}/settings/personas`
export const SALES_CONTENT_BRAND_PROFILE_PATH = `${SALES_CONTENT_BASE_PATH}/settings/brand-profile`

// 제작 섹션
export const SALES_CONTENT_IDEATION_PATH = `${SALES_CONTENT_BASE_PATH}/ideation`
export const SALES_CONTENT_CONTENTS_PATH = `${SALES_CONTENT_BASE_PATH}/contents`
export const SALES_CONTENT_TEMPLATES_PATH = `${SALES_CONTENT_BASE_PATH}/templates`

// 배포 섹션
export const SALES_CONTENT_CHANNELS_PATH = `${SALES_CONTENT_BASE_PATH}/channels`
export const SALES_CONTENT_DEPLOYMENTS_PATH = `${SALES_CONTENT_BASE_PATH}/deployments`

// 성과·규칙 섹션
export const SALES_CONTENT_ANALYTICS_PATH = `${SALES_CONTENT_BASE_PATH}/analytics`
export const SALES_CONTENT_RULES_PATH = `${SALES_CONTENT_BASE_PATH}/rules`

// 통합 설정 섹션 (PR-A: 평탄화 재구성)
export const SALES_CONTENT_SETTINGS_PATH = `${SALES_CONTENT_BASE_PATH}/settings`

export function getSalesContentIdeationPath(id: string): string {
  return `${SALES_CONTENT_IDEATION_PATH}/${id}`
}

export function getSalesContentContentPath(id: string): string {
  return `${SALES_CONTENT_CONTENTS_PATH}/${id}`
}

export function getSalesContentDeploymentPath(id: string): string {
  return `${SALES_CONTENT_DEPLOYMENTS_PATH}/${id}`
}

export function getSalesContentAnalyticsPath(deploymentId: string): string {
  return `${SALES_CONTENT_ANALYTICS_PATH}/${deploymentId}`
}

// ─── 재무 관리 (Finance) ───────────────────────────────────────────────────────
export const FINANCE_DECK_ID = 'finance'
export const FINANCE_BASE_PATH = '/d/finance'
export const FINANCE_DASHBOARD_PATH = `${FINANCE_BASE_PATH}/dashboard`
export const FINANCE_CASHFLOW_PATH = `${FINANCE_BASE_PATH}/cashflow`
export const FINANCE_BALANCE_TREND_PATH = `${FINANCE_BASE_PATH}/balance-trend`
export const FINANCE_TRANSACTIONS_PATH = `${FINANCE_BASE_PATH}/transactions`
export const FINANCE_UPLOAD_PATH = `${FINANCE_BASE_PATH}/upload`
export const FINANCE_IMPORTS_PATH = `${FINANCE_BASE_PATH}/imports`
export const FINANCE_MAPPING_RULES_PATH = `${FINANCE_BASE_PATH}/mapping-rules`
export const FINANCE_ACCOUNTS_PATH = `${FINANCE_BASE_PATH}/accounts`
export const FINANCE_BALANCES_PATH = `${FINANCE_BASE_PATH}/balances`

// ─── 모집 관리 (Recruiting) ───────────────────────────────────────────────────
export const RECRUITING_DECK_ID = 'recruiting'
export const RECRUITING_BASE_PATH = '/d/recruiting'
export const RECRUITING_HOME_PATH = `${RECRUITING_BASE_PATH}/home`
export const RECRUITING_POSTINGS_PATH = `${RECRUITING_BASE_PATH}/postings`
export const RECRUITING_APPLICATIONS_PATH = `${RECRUITING_BASE_PATH}/applications`
export const RECRUITING_BLACKLIST_PATH = `${RECRUITING_BASE_PATH}/blacklist`
export const RECRUITING_DETAIL_TEMPLATES_PATH = `${RECRUITING_BASE_PATH}/templates`
export const RECRUITING_SETTINGS_PATH = `${RECRUITING_BASE_PATH}/settings`
export const RECRUITING_COMPANY_PATH = `${RECRUITING_BASE_PATH}/settings/company`
export const RECRUITING_STORES_PATH = `${RECRUITING_BASE_PATH}/settings/stores`
export const RECRUITING_POSITIONS_PATH = `${RECRUITING_BASE_PATH}/settings/positions`
export const RECRUITING_MESSAGES_PATH = `${RECRUITING_BASE_PATH}/settings/messages`

export function getRecruitingPostingPath(
  id: string,
  opts?: { tab?: 'recruit' | 'applicants' }
): string {
  const base = `${RECRUITING_POSTINGS_PATH}/${id}`
  return opts?.tab ? `${base}?tab=${opts.tab}` : base
}

export function getRecruitingPostingBuildPath(id: string, step?: string): string {
  const base = `${RECRUITING_POSTINGS_PATH}/${id}/build`
  return step ? `${base}/${step}` : base
}

export function getRecruitingPostingDetailPath(id: string): string {
  return `${RECRUITING_POSTINGS_PATH}/${id}`
}

/** 지원자 상세 경로. from 은 상세에서 돌아갈(삭제 후 포함) 목록 주소다. */
export function getRecruitingApplicationPath(id: string, from?: string): string {
  const path = `${RECRUITING_APPLICATIONS_PATH}/${id}`
  return from ? `${path}?from=${encodeURIComponent(from)}` : path
}

/** 돌아갈 주소는 모집 관리 내부 경로만 허용한다(외부 이동 차단). 아니면 전체 지원자 목록. */
export function safeRecruitingReturnPath(from: unknown): string {
  return typeof from === 'string' &&
    from.startsWith('/d/recruiting/') &&
    !from.includes('//') &&
    !from.includes('\\')
    ? from
    : RECRUITING_APPLICATIONS_PATH
}

// ─── 문의 관리 (Inquiry) ──────────────────────────────────────────────────────
export const INQUIRY_BASE_PATH = '/d/inquiry'
export const INQUIRY_INBOX_PATH = `${INQUIRY_BASE_PATH}/inbox`
export const INQUIRY_HOME_PATH = `${INQUIRY_BASE_PATH}/home`
export const INQUIRY_FORMS_PATH = `${INQUIRY_BASE_PATH}/forms`
export const INQUIRY_SETTINGS_PATH = `${INQUIRY_BASE_PATH}/settings`
export const INQUIRY_KNOWLEDGE_PATH = `${INQUIRY_BASE_PATH}/knowledge`
export const INQUIRY_FORM_NEW_PATH = `${INQUIRY_FORMS_PATH}/new`

export function getInquiryConversationPath(id: string, from?: string): string {
  // /d/inquiry/login 등 덱 예약 경로와 겹치지 않도록 c/ 아래에 둔다
  const path = `${INQUIRY_BASE_PATH}/c/${id}`
  return from ? `${path}?from=${encodeURIComponent(from)}` : path
}

/**
 * 돌아갈 주소는 문의 관리 내부 경로만 허용한다(외부 이동 차단). 아니면 문의함.
 * 예전 주소 `/d/inquiry?` 도 허용한다(리다이렉트로 문의함에 닿는다). `..` 구간은 경로 우회라 거부.
 */
export function safeInquiryReturnPath(from: unknown): string {
  if (typeof from !== 'string') return INQUIRY_INBOX_PATH
  if (!from.startsWith(`${INQUIRY_BASE_PATH}/`) && !from.startsWith(`${INQUIRY_BASE_PATH}?`))
    return INQUIRY_INBOX_PATH
  // 인코딩(%2e%2e, %2f)으로 우회하지 못하게 경로를 디코딩해 다시 검사한다
  let decoded: string
  try {
    decoded = decodeURIComponent(from)
  } catch {
    return INQUIRY_INBOX_PATH
  }
  const segments = decoded.split(/[?#]/)[0]!.split('/')
  const bad =
    from.includes('//') ||
    from.includes('\\') ||
    decoded.includes('//') ||
    decoded.includes('\\') ||
    segments.some((seg) => seg === '..' || seg === '.')
  return bad ? INQUIRY_INBOX_PATH : from
}

export function getInquiryFormPath(id: string): string {
  return `${INQUIRY_FORMS_PATH}/${id}`
}

/** 공개 문의 폼 주소(경로). 삽입 스크립트 경로는 `/inquiry/embed.js`. */
export function getInquiryPublicFormPath(uuid: string): string {
  return `/f/${uuid}`
}

// ─── 채용 관리 ① 공고 제작 (Hiring Posts) ─────────────────────────────────────
/** @deprecated recruiting 통합으로 대체 — 리다이렉트 전용 */
export const HIRING_POSTS_DECK_ID = 'hiring-posts'
/** @deprecated recruiting 통합으로 대체 — 리다이렉트 전용 */
export const HIRING_POSTS_BASE_PATH = '/d/hiring-posts'
/** @deprecated recruiting 통합으로 대체 — 리다이렉트 전용 */
export const HIRING_POSTS_HOME_PATH = `${HIRING_POSTS_BASE_PATH}/home`
/** @deprecated recruiting 통합으로 대체 — 리다이렉트 전용 */
export const HIRING_POSTS_POSTINGS_PATH = `${HIRING_POSTS_BASE_PATH}/postings`
/** @deprecated recruiting 통합으로 대체 — 리다이렉트 전용 */
export const HIRING_POSTS_TEMPLATES_PATH = `${HIRING_POSTS_BASE_PATH}/templates`
/** @deprecated recruiting 통합으로 대체 — 리다이렉트 전용 */
export const HIRING_POSTS_STORES_PATH = `${HIRING_POSTS_BASE_PATH}/settings/stores`
/** @deprecated recruiting 통합으로 대체 — 리다이렉트 전용 */
export const HIRING_POSTS_POSITIONS_PATH = `${HIRING_POSTS_BASE_PATH}/settings/positions`

/** @deprecated recruiting 통합으로 대체 — 리다이렉트 전용 */
export function getHiringPostingPath(id: string): string {
  return `${HIRING_POSTS_POSTINGS_PATH}/${id}`
}

/** @deprecated recruiting 통합으로 대체 — 리다이렉트 전용 */
export function getHiringPostingBuildPath(id: string, step?: string): string {
  const base = `${HIRING_POSTS_POSTINGS_PATH}/${id}/build`
  return step ? `${base}/${step}` : base
}

// ─── 채용 관리 ② 지원자 관리 (Hiring Applicants) ──────────────────────────────
/** @deprecated recruiting 통합으로 대체 — 리다이렉트 전용 */
export const HIRING_APPLICANTS_DECK_ID = 'hiring-applicants'
/** @deprecated recruiting 통합으로 대체 — 리다이렉트 전용 */
export const HIRING_APPLICANTS_BASE_PATH = '/d/hiring-applicants'
/** @deprecated recruiting 통합으로 대체 — 리다이렉트 전용 */
export const HIRING_APPLICANTS_HOME_PATH = `${HIRING_APPLICANTS_BASE_PATH}/home`
/** @deprecated recruiting 통합으로 대체 — 리다이렉트 전용 */
export const HIRING_APPLICANTS_LIST_PATH = `${HIRING_APPLICANTS_BASE_PATH}/applications`
/** @deprecated recruiting 통합으로 대체 — 리다이렉트 전용 */
export const HIRING_APPLICANTS_BLACKLIST_PATH = `${HIRING_APPLICANTS_BASE_PATH}/blacklist`
/** @deprecated recruiting 통합으로 대체 — 리다이렉트 전용 */
export const HIRING_APPLICANTS_TEMPLATES_PATH = `${HIRING_APPLICANTS_BASE_PATH}/message-templates`

/** @deprecated recruiting 통합으로 대체 — 리다이렉트 전용 */
export function getHiringApplicationPath(id: string): string {
  return `${HIRING_APPLICANTS_LIST_PATH}/${id}`
}

// ─── 채용 공개 (무인증) ────────────────────────────────────────────────────────
export function getHiringPublicPostingPath(uuid: string): string {
  return `/p/${uuid}`
}

export function getHiringPublicApplyPath(uuid: string): string {
  return `/p/${uuid}/apply`
}

// ─── 승인 큐 (전역, deck-scope 아님) ───────────────────────────────────────────
export const APPROVALS_PATH = '/approvals'

// ─── 설정 (전역, deck-scope 아님) ─────────────────────────────────────────────
export const SETTINGS_INTEGRATIONS_PATH = '/settings/integrations'
export const SETTINGS_COMPANY_PATH = '/settings/company'
export const SETTINGS_BILLING_PATH = '/settings/billing'
export const SETTINGS_AI_PATH = '/settings/ai'
export const SETTINGS_ACCOUNT_PATH = '/settings/account'
export const SETTINGS_PAYMENTS_PATH = '/settings/payments'
export const SETTINGS_MEMBERS_PATH = '/settings/members'

// ─── Naver Ads ─────────────────────────────────────────────────────────────────
export const NAVER_ADS_DECK_ID = 'naver-ads'
export const NAVER_ADS_BASE_PATH = '/d/naver-ads'
export const NAVER_ADS_SEARCH_TERMS_PATH = `${NAVER_ADS_BASE_PATH}/search-terms`

// ─── Company Admin ─────────────────────────────────────────────────────────────
export const COMPANY_ADMIN_DECK_ID = 'company-admin'
export const COMPANY_ADMIN_BASE_PATH = '/d/company-admin'
export const COMPANY_ADMIN_DOCUMENTS_PATH = '/d/company-admin/documents'
export const COMPANY_ADMIN_SETTINGS_PATH = '/d/company-admin/settings'
export const COMPANY_ADMIN_ONBOARDING_PATH = '/d/company-admin/onboarding'
