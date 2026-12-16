import { formatDateToYmdKst } from '@/lib/date-range'

/**
 * 쿠팡 광고 「제외 키워드」 후보 규칙 — 서버 상수, 모든 작업 공간 공통(설정 화면 없음).
 * 계획: docs/superpowers/plans/2026-11-25-coupang-negative-keyword-cards.md
 *
 * 주문 = COALESCE(orders14d, orders1d) — 주간 분석(data-builder.ts)과 같은 기준.
 * 집계 단위 = 캠페인 × 검색어(adType·adGroup·optionId 합침).
 */
export const NEGATIVE_KEYWORD_RULES = {
  WINDOW_DAYS: 30,
  MIN_AD_COST: 10_000,
  MIN_CLICKS: 10,
  PROTECT_DAYS: 90,
  // 제거 당일·다음날·다다음날 지출은 광고센터 반영 지연으로 보고 경고하지 않는다.
  SPENDING_AFTER_REMOVAL_GRACE_DAYS: 2,
  DISMISS_DAYS: 30,
  // ── 2단계: 관련성 검토·단어 사전·마진 손실 ──
  REVIEW_MIN_AD_COST: 3_000,
  RELEVANT_HIDE_DAYS: 90,
  TERM_MIN_LENGTH: 2,
  TERM_MAX_LENGTH: 50,
  // 마진 판정 창 = 오늘 기준 15~104일 전(최근 14일은 주문 14일 귀속 미확정이라 제외)
  MARGIN_WINDOW_DAYS: 90,
  MARGIN_SKIP_RECENT_DAYS: 14,
  MARGIN_MIN_CLICKS: 30,
  MARGIN_ROAS_RATIO: 0.8,
  // 마진 창 캠페인 광고비 중 이 비중 이상이면 주력 검색어 — 제외보다 입찰·목표 조정 대상으로 표시
  CORE_KEYWORD_AD_SHARE: 0.2,
  BREAKEVEN_MIN_COVERAGE: 0.5,
  BREAKEVEN_MIN_ROAS: 100,
  BREAKEVEN_MAX_ROAS: 2000,
} as const

const DAY_MS = 24 * 60 * 60 * 1000

/** SQL 집계 결과 한 행(캠페인 × 검색어, 90일 창). 30일 합은 같은 쿼리에서 FILTER 로 계산. */
export interface KeywordAggRow {
  campaignId: string
  keyword: string
  adCost30: number
  clicks30: number
  orders30: number
  /** 30일 안에서 광고비가 나간 마지막 날(KST, YYYY-MM-DD) */
  lastSpendDate: string | null
  adCost90: number
  orders90: number
  revenue90: number
  /** 최근 30일 매출 — 캠페인 객단가·마진 손실의 최근 ROAS 용(생략 시 0) */
  revenue30?: number
  /** 마진 창(15~104일 전) 합계 — 생략 시 0 */
  marginAdCost?: number
  marginClicks?: number
  marginOrders?: number
  marginRevenue?: number
}

export interface KeywordStatusRow {
  campaignId: string
  keyword: string
  removedAt: Date | null
  dismissedUntil: Date | null
  /** 「관련 있음」 숨김 만료 시각 */
  relevantUntil?: Date | null
}

export interface TermRow {
  campaignId: string
  term: string
  normalized: string
}

export interface CandidateKeyword {
  keyword: string
  adCost30: number
  clicks30: number
  orders30: number
  lastSpendDate: string | null
}

export interface ProtectedKeyword extends CandidateKeyword {
  /** 사전 단어에 걸린 검색어면 그 단어(후보에서 보호로 빠진 이유 표시) */
  matchedTerm?: string
  orders90: number
  revenue90: number
  adCost90: number
  /** 90일 ROAS(%) — 광고비 0이면 null */
  roas90: number | null
}

/** 사전 단어에 걸려 후보가 된 검색어(숫자 규칙 후보와 겹치면 candidates 에만 나온다) */
export interface TermCandidateKeyword extends CandidateKeyword {
  matchedTerm: string
}

/** 관련성 검토 대상 — 30일 광고비 3천 원 이상·주문 0 */
export interface ReviewKeyword extends CandidateKeyword {
  /** 90일 주문(화면이 「최근에 팔린 적 있음」 표시에 쓸 수 있음) */
  orders90: number
}

/** 마진 손실 검색어 — 추정 손실(estimatedLoss)은 음수 = 손해 */
export interface MarginLossKeyword {
  keyword: string
  /** 마진 창(15~104일 전) 합계 */
  adCost: number
  clicks: number
  orders: number
  revenue: number
  /** 마진 창 ROAS(%) */
  roas: number
  /** 매출 ÷ (손익분기ROAS/100) − 광고비. 음수 = 손해 */
  estimatedLoss: number
  /** 최근 30일 ROAS(%) — 30일 광고비 0이면 null */
  roas30: number | null
  /** 최근 30일 ROAS 가 손익분기 이상 */
  recovered: boolean
  /** 마진 창 캠페인 광고비 중 이 검색어 비중(0~1) */
  adShare: number
  /** 주력 검색어(adShare ≥ CORE_KEYWORD_AD_SHARE) — 제외보다 입찰·목표 조정 대상 */
  core: boolean
}

export interface CampaignTermView {
  id?: string
  term: string
}

export interface CampaignNegativeKeywords {
  campaignId: string
  campaignName: string
  /** 워크덱에서 제거 표시한 키워드 수(광고센터 실제 등록 수 아님) */
  removedCount: number
  candidates: CandidateKeyword[]
  /** 사전 매칭 후보 — 리포트·Slack 의 candidates 에는 들어가지 않는다 */
  termCandidates: TermCandidateKeyword[]
  protected: ProtectedKeyword[]
  review: ReviewKeyword[]
  /** 손익분기 ROAS 가 없으면 항상 빈 배열 */
  marginLoss: MarginLossKeyword[]
  /** 손익분기 ROAS(%) — 미설정이면 null */
  breakevenRoas: number | null
  /** 이 캠페인 숫자 규칙의 광고비 하한(손익분기 CPA, 없으면 10,000) */
  minAdCost: number
  terms: CampaignTermView[]
}

export interface SpendingAfterRemovalKeyword {
  campaignId: string
  campaignName: string
  keyword: string
  removedAt: string
  lastSpendDate: string
  lastSpendAmount: number
  /** 최근 30일 중 유예 이후 지출 합 */
  spendAfterRemoval: number
}

export interface NegativeKeywordCandidatesResponse {
  rules: typeof NEGATIVE_KEYWORD_RULES
  /** 집계 기간(KST, 양끝 포함). 오늘은 제외. */
  period: { start: string; end: string }
  campaigns: CampaignNegativeKeywords[]
  spendingAfterRemoval: SpendingAfterRemovalKeyword[]
}

/** YYYY-MM-DD (KST) */
export const kstDateKey = formatDateToYmdKst

/** 반열린 구간 [start, end) — end = 오늘 00:00 KST(오늘 제외). AdRecord.date 는 KST 자정 시각으로 저장된다. */
export function negativeKeywordWindow(now: Date) {
  const end = new Date(`${kstDateKey(now)}T00:00:00+09:00`)
  return {
    end,
    start30: new Date(end.getTime() - NEGATIVE_KEYWORD_RULES.WINDOW_DAYS * DAY_MS),
    start90: new Date(end.getTime() - NEGATIVE_KEYWORD_RULES.PROTECT_DAYS * DAY_MS),
    /** 마진 창 [marginStart, marginEnd) = 104일 전 ~ 14일 전(15~104일 전 90일) */
    marginStart: new Date(
      end.getTime() -
        (NEGATIVE_KEYWORD_RULES.MARGIN_WINDOW_DAYS +
          NEGATIVE_KEYWORD_RULES.MARGIN_SKIP_RECENT_DAYS) *
          DAY_MS
    ),
    marginEnd: new Date(end.getTime() - NEGATIVE_KEYWORD_RULES.MARGIN_SKIP_RECENT_DAYS * DAY_MS),
  }
}

/** 사전 단어 정규화 — NFC·모든 공백 제거·소문자 */
export function normalizeTerm(s: string): string {
  return s.normalize('NFC').replace(/\s+/g, '').toLowerCase()
}

/** 검색어가 사전에 걸리면 처음 걸린 단어(표시용 원문), 아니면 null. 공백 무시 부분 일치. */
export function matchTerms(
  keyword: string,
  terms: ReadonlyArray<{ term: string; normalized: string }>
): string | null {
  if (terms.length === 0) return null
  const k = normalizeTerm(keyword)
  for (const t of terms) if (t.normalized && k.includes(t.normalized)) return t.term
  return null
}

/** 손익분기 CPA = 객단가 ÷ (손익분기 ROAS/100). 객단가·손익분기 없으면 기본 하한. */
export function breakevenCpa(
  revenue30: number,
  orders30: number,
  breakevenRoas: number | null | undefined
): number {
  if (!breakevenRoas || breakevenRoas <= 0 || orders30 <= 0 || revenue30 <= 0) {
    return NEGATIVE_KEYWORD_RULES.MIN_AD_COST
  }
  return Math.round(revenue30 / orders30 / (breakevenRoas / 100))
}

function statusKey(campaignId: string, keyword: string) {
  return `${campaignId}\u0000${keyword}`
}

export interface ClassifyOptions {
  terms?: TermRow[]
  /** campaignId → 손익분기 ROAS(%) */
  breakevens?: Map<string, number>
}

/**
 * 후보·보호·검토·마진 손실 분류.
 * - 후보 = 30일 조건(캠페인별 광고비 하한·클릭 10·주문 0) + 90일 주문 0 + 제거 표시 없음 + 「제외 안 함」 기간 아님.
 * - 사전 후보 = 사전 단어에 걸리고 30일 지출>0·90일 주문 0(금액·클릭 무관). 숫자 후보와 겹치면 candidates 에만.
 * - 보호 = 숫자 조건 또는 사전 매칭이면서 90일 주문 > 0.
 * - 검토 = 30일 광고비 ≥ 3천·30일 주문 0·제거 안 함·「관련 있음」 기간 아님·사전 미매칭·후보 아님.
 * - 마진 손실 = 손익분기가 있는 캠페인에서 마진 창 클릭 ≥ 30·주문 ≥ 1·ROAS < 손익분기 × 0.8(제거 표시 제외).
 * 캠페인은 30일 지출이 있는 검색어가 있거나 마진 손실이 있는 곳만 나온다.
 */
export function classifyKeywords(
  rows: KeywordAggRow[],
  statuses: KeywordStatusRow[],
  campaignNames: Map<string, string>,
  now: Date,
  opts: ClassifyOptions = {}
): CampaignNegativeKeywords[] {
  const R = NEGATIVE_KEYWORD_RULES
  const statusMap = new Map(statuses.map((s) => [statusKey(s.campaignId, s.keyword), s]))
  const removedCount = new Map<string, number>()
  for (const s of statuses) {
    if (s.removedAt) removedCount.set(s.campaignId, (removedCount.get(s.campaignId) ?? 0) + 1)
  }
  const termsByCampaign = new Map<string, TermRow[]>()
  for (const t of opts.terms ?? []) {
    const arr = termsByCampaign.get(t.campaignId) ?? []
    arr.push(t)
    termsByCampaign.set(t.campaignId, arr)
  }
  // 캠페인별 30일 객단가 재료(검색어 행 합계)
  const sales30 = new Map<string, { revenue: number; orders: number }>()
  const marginAdTotal = new Map<string, number>()
  for (const r of rows) {
    const cur = sales30.get(r.campaignId) ?? { revenue: 0, orders: 0 }
    cur.revenue += r.revenue30 ?? 0
    cur.orders += r.orders30
    sales30.set(r.campaignId, cur)
    marginAdTotal.set(r.campaignId, (marginAdTotal.get(r.campaignId) ?? 0) + (r.marginAdCost ?? 0))
  }

  const byCampaign = new Map<string, CampaignNegativeKeywords>()
  const getCampaign = (campaignId: string) => {
    let c = byCampaign.get(campaignId)
    if (!c) {
      const be = opts.breakevens?.get(campaignId) ?? null
      const s = sales30.get(campaignId) ?? { revenue: 0, orders: 0 }
      c = {
        campaignId,
        campaignName: campaignNames.get(campaignId) ?? campaignId,
        removedCount: removedCount.get(campaignId) ?? 0,
        candidates: [],
        termCandidates: [],
        protected: [],
        review: [],
        marginLoss: [],
        breakevenRoas: be,
        minAdCost: breakevenCpa(s.revenue, s.orders, be),
        terms: (termsByCampaign.get(campaignId) ?? []).map((t) => ({ term: t.term })),
      }
      byCampaign.set(campaignId, c)
    }
    return c
  }

  for (const r of rows) {
    if (r.adCost30 > 0) getCampaign(r.campaignId)
    const status = statusMap.get(statusKey(r.campaignId, r.keyword))
    if (status?.removedAt) continue

    // 마진 손실 — 30일 지출이 없어도 마진 창 지출이 있으면 판정한다
    const be = opts.breakevens?.get(r.campaignId)
    const mAd = r.marginAdCost ?? 0
    const mRev = r.marginRevenue ?? 0
    const marginDismissed = !!(status?.dismissedUntil && status.dismissedUntil > now)
    if (
      be &&
      !marginDismissed &&
      mAd > 0 &&
      (r.marginClicks ?? 0) >= R.MARGIN_MIN_CLICKS &&
      (r.marginOrders ?? 0) >= 1 &&
      (mRev / mAd) * 100 < be * R.MARGIN_ROAS_RATIO
    ) {
      const roas30 = r.adCost30 > 0 ? Math.round(((r.revenue30 ?? 0) / r.adCost30) * 100) : null
      getCampaign(r.campaignId).marginLoss.push({
        keyword: r.keyword,
        adCost: mAd,
        clicks: r.marginClicks ?? 0,
        orders: r.marginOrders ?? 0,
        revenue: mRev,
        roas: Math.round((mRev / mAd) * 100),
        estimatedLoss: Math.round(mRev / (be / 100) - mAd),
        roas30,
        recovered: roas30 != null && roas30 >= be,
        ...(() => {
          const total = marginAdTotal.get(r.campaignId) ?? 0
          const adShare = total > 0 ? mAd / total : 0
          return { adShare, core: adShare >= R.CORE_KEYWORD_AD_SHARE }
        })(),
      })
    }
    if (r.adCost30 <= 0) continue

    const c = getCampaign(r.campaignId)
    const matchedTerm = matchTerms(r.keyword, termsByCampaign.get(r.campaignId) ?? [])
    const numeric = r.adCost30 >= c.minAdCost && r.clicks30 >= R.MIN_CLICKS && r.orders30 === 0
    const base: CandidateKeyword = {
      keyword: r.keyword,
      adCost30: r.adCost30,
      clicks30: r.clicks30,
      orders30: r.orders30,
      lastSpendDate: r.lastSpendDate,
    }
    const dismissed = !!status?.dismissedUntil && status.dismissedUntil > now

    if ((numeric || matchedTerm) && r.orders90 > 0) {
      // 30일 주문이 있는 검색어는 숫자 조건엔 안 걸리므로, 사전에 걸린 경우만 보호에 올린다
      c.protected.push({
        ...base,
        ...(matchedTerm && { matchedTerm }),
        orders90: r.orders90,
        revenue90: r.revenue90,
        adCost90: r.adCost90,
        roas90: r.adCost90 > 0 ? Math.round((r.revenue90 / r.adCost90) * 100) : null,
      })
      continue
    }
    if (numeric) {
      if (!dismissed) c.candidates.push(base)
      continue
    }
    if (matchedTerm) {
      if (!dismissed) c.termCandidates.push({ ...base, matchedTerm })
      continue
    }
    if (
      r.adCost30 >= R.REVIEW_MIN_AD_COST &&
      r.orders30 === 0 &&
      // 90일 안에 팔린 검색어는 상품과 맞는다는 근거가 있어 관련성 검토 대상이 아니다
      r.orders90 === 0 &&
      !(status?.relevantUntil && status.relevantUntil > now)
    ) {
      c.review.push({ ...base, orders90: r.orders90 })
    }
  }

  const sumCost = (c: CampaignNegativeKeywords) => c.candidates.reduce((a, k) => a + k.adCost30, 0)
  const list = [...byCampaign.values()]
  for (const c of list) {
    c.candidates.sort((a, b) => b.adCost30 - a.adCost30)
    c.termCandidates.sort((a, b) => b.adCost30 - a.adCost30)
    c.protected.sort((a, b) => b.adCost30 - a.adCost30)
    c.review.sort((a, b) => b.adCost30 - a.adCost30)
    c.marginLoss.sort((a, b) => a.estimatedLoss - b.estimatedLoss)
  }
  return list.sort(
    (a, b) => sumCost(b) - sumCost(a) || a.campaignName.localeCompare(b.campaignName)
  )
}
