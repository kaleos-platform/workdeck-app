/**
 * 개요·검색어 성과 화면의 URL 쿼리 해석·기간 계산·링크 생성 (순수 함수).
 */
import { NAVER_ADS_BASE_PATH, NAVER_ADS_SEARCH_TERMS_PATH } from '@/lib/deck-routes'
import { addDays, kstToday, ymdToDate } from './plan'

export const RANGE_DAYS = [7, 30, 90] as const
export type RangeDays = (typeof RANGE_DAYS)[number]
export const SORT_KEYS = [
  'cost',
  'impressions',
  'clicks',
  'ctr',
  'purchaseCount',
  'cvr',
  'purchaseAmount',
  'purchaseRoas',
  'allRoas',
] as const
export type SortKey = (typeof SORT_KEYS)[number]
export const PAGE_SIZE = 50
export type RawQuery = Record<string, string | string[] | undefined>
export type Period = { from: string; to: string; isDefault: boolean }
export type ViewParams = { period: Period; brand: string | null }
export type SearchTermParams = ViewParams & {
  campaign: string | null
  adgroup: string | null
  q: string
  page: number
  sort: SortKey
  dir: 'asc' | 'desc'
}

export const MAX_PERIOD_DAYS = 365
const DEFAULT_DAYS: RangeDays = 30
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
const Q_MAX = 100

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? ''
const parseId = (v: string | string[] | undefined) => (ID_PATTERN.test(first(v)) ? first(v) : null)

/** YYYY-MM-DD 형식, 연도 1000 이상, 실제로 있는 날 */
export function validYmd(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || v < '1000') return false
  const date = ymdToDate(v)
  // 무효 Date 의 toISOString 은 던지므로 유효성부터 본다
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === v
}

export function yesterdayKst(now: Date): string {
  return addDays(kstToday(now), -1)
}

export function makePeriod(from: string, to: string, yesterday: string): Period {
  const isDefault = to === yesterday && from === addDays(yesterday, 1 - DEFAULT_DAYS)
  return { from, to, isDefault }
}

/** yesterday 에서 끝나는 최근 days 일 */
const lastDays = (days: number, yesterday: string) =>
  makePeriod(addDays(yesterday, 1 - days), yesterday, yesterday)

export type QuickKey = 'yesterday' | 'last7' | 'last30' | 'last90' | 'thisMonth' | 'lastMonth'
/** period 가 null 이면 비활성 */
export type QuickPeriod = { key: QuickKey; label: string; period: Period | null }

export function quickPeriods(now: Date): QuickPeriod[] {
  const y = yesterdayKst(now)
  const monthStart = `${addDays(y, 1).slice(0, 7)}-01` // 오늘이 속한 달 1일
  const lastMonthEnd = addDays(monthStart, -1)
  return [
    { key: 'yesterday', label: '어제', period: lastDays(1, y) },
    { key: 'last7', label: '최근 7일', period: lastDays(7, y) },
    { key: 'last30', label: '최근 30일', period: lastDays(30, y) },
    { key: 'last90', label: '최근 90일', period: lastDays(90, y) },
    {
      key: 'thisMonth',
      label: '이번 달',
      // 매달 1일은 끝난 날이 없다
      period: addDays(y, 1) === monthStart ? null : makePeriod(monthStart, y, y),
    },
    {
      key: 'lastMonth',
      label: '지난 달',
      period: makePeriod(`${lastMonthEnd.slice(0, 7)}-01`, lastMonthEnd, y),
    },
  ]
}

export function samePeriod(a: Period, b: Period | null): boolean {
  return a.from === b?.from && a.to === b.to
}

/** 날짜 칸 한쪽을 고친 기간. 무효·빈 값은 null, 뒤집히거나 365일을 넘으면 반대쪽을 맞춘다 */
export function editPeriod(
  current: Period,
  edge: 'from' | 'to',
  value: string,
  yesterday: string
): Period | null {
  if (!validYmd(value)) return null
  const edited = value > yesterday ? yesterday : value
  let from = edge === 'from' ? edited : current.from
  let to = edge === 'to' ? edited : current.to
  if (from > to) from = to = edited
  if (to > addDays(from, MAX_PERIOD_DAYS - 1)) {
    if (edge === 'from') to = addDays(from, MAX_PERIOD_DAYS - 1)
    else from = addDays(to, 1 - MAX_PERIOD_DAYS)
  }
  return makePeriod(from, to, yesterday)
}

/** from·to → 옛 days 링크 → 기본 30일 */
function parsePeriod(sp: RawQuery, now: Date): Period {
  const y = yesterdayKst(now)
  let from = first(sp.from)
  let to = first(sp.to)
  if (validYmd(from) && validYmd(to)) {
    if (to > y) to = y
    const min = addDays(to, 1 - MAX_PERIOD_DAYS)
    if (from < min) from = min
    if (from <= to) return makePeriod(from, to, y)
  }
  return lastDays(RANGE_DAYS.find((d) => String(d) === first(sp.days)) ?? DEFAULT_DAYS, y)
}

export function parseViewParams(sp: RawQuery, now: Date): ViewParams {
  return { period: parsePeriod(sp, now), brand: parseId(sp.brand) }
}

export function parseSearchTermParams(sp: RawQuery, now: Date): SearchTermParams {
  const [key, order] = first(sp.sort).split(':')
  const sort = SORT_KEYS.find((k) => k === key)
  const page = Number(first(sp.page))
  return {
    ...parseViewParams(sp, now),
    campaign: parseId(sp.campaign),
    adgroup: parseId(sp.adgroup),
    q: first(sp.q).trim().slice(0, Q_MAX),
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
    sort: sort ?? 'cost',
    dir: sort && order === 'asc' ? 'asc' : 'desc',
  }
}

/** dates 는 from~to 오름차순 */
export function dateRange(period: Period): { from: string; to: string; dates: string[] } {
  const { from, to } = period
  const dates: string[] = []
  for (let d = from; d <= to; d = addDays(d, 1)) dates.push(d)
  return { from, to, dates }
}

// 쿼리 순서 고정: from, to, brand, campaign, adgroup, q, sort, page
function href(path: string, p: Partial<SearchTermParams>): string {
  const query = new URLSearchParams()
  if (p.period && !p.period.isDefault) {
    query.set('from', p.period.from)
    query.set('to', p.period.to)
  }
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

/** 기본값(최근 30일, page 1, sort cost desc, 빈 값)은 쿼리에서 뺀다 */
export function overviewHref(p: Partial<ViewParams>): string {
  return href(NAVER_ADS_BASE_PATH, { period: p.period, brand: p.brand })
}

export function searchTermsHref(p: Partial<SearchTermParams>): string {
  return href(NAVER_ADS_SEARCH_TERMS_PATH, p)
}
