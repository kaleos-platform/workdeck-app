/**
 * 개요·검색어 성과 화면의 URL 쿼리 해석·기간 계산·링크 생성 (순수 함수).
 */
import { NAVER_ADS_BASE_PATH, NAVER_ADS_SEARCH_TERMS_PATH } from '@/lib/deck-routes'
import { addDays, kstToday } from './plan'

export const RANGE_DAYS = [7, 30, 90] as const
export type RangeDays = (typeof RANGE_DAYS)[number]
export const SORT_KEYS = [
  'cost',
  'impressions',
  'clicks',
  'purchaseCount',
  'purchaseAmount',
  'purchaseRoas',
  'allRoas',
] as const
export type SortKey = (typeof SORT_KEYS)[number]
export const PAGE_SIZE = 50
export type RawQuery = Record<string, string | string[] | undefined>
export type ViewParams = { days: RangeDays; brand: string | null }
export type SearchTermParams = ViewParams & {
  campaign: string | null
  adgroup: string | null
  q: string
  page: number
  sort: SortKey
  dir: 'asc' | 'desc'
}

const DEFAULT_DAYS: RangeDays = 30
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
const Q_MAX = 100

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? ''
const parseId = (v: string | string[] | undefined) => (ID_PATTERN.test(first(v)) ? first(v) : null)

export function parseViewParams(sp: RawQuery): ViewParams {
  const days = RANGE_DAYS.find((d) => String(d) === first(sp.days)) ?? DEFAULT_DAYS
  return { days, brand: parseId(sp.brand) }
}

export function parseSearchTermParams(sp: RawQuery): SearchTermParams {
  const [key, order] = first(sp.sort).split(':')
  const sort = SORT_KEYS.find((k) => k === key)
  const page = Number(first(sp.page))
  return {
    ...parseViewParams(sp),
    campaign: parseId(sp.campaign),
    adgroup: parseId(sp.adgroup),
    q: first(sp.q).trim().slice(0, Q_MAX),
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
    sort: sort ?? 'cost',
    dir: sort && order === 'asc' ? 'asc' : 'desc',
  }
}

/** to = 어제(KST), from = to - (days-1). dates 는 오름차순 */
export function dateRange(
  now: Date,
  days: RangeDays
): { from: string; to: string; dates: string[] } {
  const to = addDays(kstToday(now), -1)
  const dates = Array.from({ length: days }, (_, i) => addDays(to, i - days + 1))
  return { from: dates[0], to, dates }
}

// 쿼리 순서 고정: days, brand, campaign, adgroup, q, sort, page
function href(path: string, p: Partial<SearchTermParams>): string {
  const query = new URLSearchParams()
  if (p.days && p.days !== DEFAULT_DAYS) query.set('days', String(p.days))
  if (p.brand) query.set('brand', p.brand)
  if (p.campaign) query.set('campaign', p.campaign)
  if (p.adgroup) query.set('adgroup', p.adgroup)
  if (p.q) query.set('q', p.q)
  const sort = p.sort ?? 'cost'
  const asc = p.dir === 'asc'
  if (sort !== 'cost' || asc) query.set('sort', asc ? `${sort}:asc` : sort)
  if (p.page && p.page > 1) query.set('page', String(p.page))
  const qs = query.toString()
  return qs ? `${path}?${qs}` : path
}

/** 기본값(days 30, page 1, sort cost desc, 빈 값)은 쿼리에서 뺀다 */
export function overviewHref(p: Partial<ViewParams>): string {
  return href(NAVER_ADS_BASE_PATH, { days: p.days, brand: p.brand })
}

export function searchTermsHref(p: Partial<SearchTermParams>): string {
  return href(NAVER_ADS_SEARCH_TERMS_PATH, p)
}
