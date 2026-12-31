/**
 * 수집 대상·활동일·대조·점검 판정 (순수 함수, DB·네트워크 없음).
 * 날짜는 KST 기준 YYYY-MM-DD 문자열로 다룬다.
 */
export type ReportType =
  | 'SHOPPINGKEYWORD_DETAIL'
  | 'SHOPPINGKEYWORD_CONVERSION_DETAIL'
  | 'AD_CONVERSION'
export type CollectStatus = 'PENDING' | 'OK' | 'NONE' | 'FAILED'

export const REPORT_TYPES: ReportType[] = [
  'SHOPPINGKEYWORD_DETAIL',
  'SHOPPINGKEYWORD_CONVERSION_DETAIL',
  'AD_CONVERSION',
]
export const RETENTION_DAYS: Record<ReportType, number> = {
  SHOPPINGKEYWORD_DETAIL: 180,
  SHOPPINGKEYWORD_CONVERSION_DETAIL: 45,
  AD_CONVERSION: 365,
}
// 매일 다시 받는 일수(어제 포함). 성과 2일은 전날 보고서가 새벽에 아직 없을 때를 대비한 값(재개 후 M5 확인해 조정).
export const REFETCH_DAYS: Record<ReportType, number> = {
  SHOPPINGKEYWORD_DETAIL: 2,
  SHOPPINGKEYWORD_CONVERSION_DETAIL: 7,
  AD_CONVERSION: 7,
}
/** 이 안의 누락·FAILED 는 매 실행 다시 시도 */
export const HEAL_DAYS = 7

// 백필은 보관이 짧은 것부터
const BACKFILL_ORDER: ReportType[] = [
  'SHOPPINGKEYWORD_CONVERSION_DETAIL',
  'SHOPPINGKEYWORD_DETAIL',
  'AD_CONVERSION',
]
const KST_MS = 9 * 3600_000
const DAY_MS = 24 * 3600_000

export function kstToday(now: Date): string {
  return new Date(now.getTime() + KST_MS).toISOString().slice(0, 10)
}

export function ymdToDate(ymd: string): Date {
  return new Date(`${ymd}T00:00:00Z`)
}

export function addDays(ymd: string, n: number): string {
  return new Date(ymdToDate(ymd).getTime() + n * DAY_MS).toISOString().slice(0, 10)
}

function ageDays(now: Date, date: string): number {
  return (ymdToDate(kstToday(now)).getTime() - ymdToDate(date).getTime()) / DAY_MS
}

export function withinRetention(now: Date, date: string, type: ReportType): boolean {
  return ageDays(now, date) <= RETENTION_DAYS[type]
}

export type LogState = {
  customerId: string
  date: string
  reportType: ReportType
  status: CollectStatus
  fetchedAt: Date | null
}
export type DueItem = { customerId: string; date: string; reportType: ReportType }

const logKey = (i: DueItem) => `${i.customerId}|${i.date}|${i.reportType}`

export function dueItems(now: Date, customerIds: string[], logs: LogState[]): DueItem[] {
  const today = kstToday(now)
  const todayStart = ymdToDate(today).getTime() - KST_MS
  const yesterday = addDays(today, -1)
  const windowStart = addDays(yesterday, -(HEAL_DAYS - 1))
  const byKey = new Map(logs.map((l) => [logKey(l), l]))
  const stale = (l: LogState) => !l.fetchedAt || l.fetchedAt.getTime() < todayStart

  const recent: DueItem[] = []
  for (let back = 0; back < HEAL_DAYS; back++) {
    const date = addDays(yesterday, -back)
    for (const reportType of REPORT_TYPES) {
      for (const customerId of customerIds) {
        const item = { customerId, date, reportType }
        const l = byKey.get(logKey(item))
        if (
          !l ||
          l.status === 'FAILED' ||
          l.status === 'PENDING' ||
          (back < REFETCH_DAYS[reportType] && stale(l))
        )
          recent.push(item)
      }
    }
  }

  const backfill = logs
    .filter(
      (l) =>
        customerIds.includes(l.customerId) &&
        l.date < windowStart &&
        withinRetention(now, l.date, l.reportType) &&
        (l.status === 'PENDING' || (l.status === 'FAILED' && stale(l)))
    )
    .sort(
      (a, b) =>
        BACKFILL_ORDER.indexOf(a.reportType) - BACKFILL_ORDER.indexOf(b.reportType) ||
        a.date.localeCompare(b.date)
    )
    .map(({ customerId, date, reportType }) => ({ customerId, date, reportType }))

  return [...recent, ...backfill]
}

export type DailyStat = { date: string; salesAmt: number; ccnt: number }

/** 비용>0 또는 전환>0 인 날, 중복 없이 오름차순 */
export function activityDays(stats: DailyStat[]): string[] {
  const days = stats.filter((s) => s.salesAmt > 0 || s.ccnt > 0).map((s) => s.date)
  return [...new Set(days)].sort()
}

/** 활동일 × 보고서 종류 중 [from, to] 안이고 보관 한도 안인 것 */
export function backfillItems(
  now: Date,
  customerId: string,
  days: string[],
  from: string,
  to: string
): DueItem[] {
  return days
    .filter((date) => date >= from && date <= to)
    .flatMap((date) =>
      REPORT_TYPES.filter((t) => withinRetention(now, date, t)).map((reportType) => ({
        customerId,
        date,
        reportType,
      }))
    )
}

export type CampaignTotals = {
  campaignId: string
  clicks: number
  cost: number
  purchaseCount: number
  purchaseAmount: number
}

type StatRow = Record<string, unknown>

// 오류 문구에는 칸 이름만 넣는다(응답 내용 금지).
function statRows(json: unknown): StatRow[] {
  const data = (json as { data?: unknown } | null)?.data
  if (!Array.isArray(data) || data.some((r) => !r || typeof r !== 'object'))
    throw new Error('/stats 응답 형식 오류: data')
  return data as StatRow[]
}

function statString(r: StatRow, key: string): string {
  const v = r[key]
  if (typeof v !== 'string' || !v) throw new Error(`/stats 응답 형식 오류: ${key}`)
  return v
}

// 칸이 없으면 0, 있는데 숫자가 아니면 조용히 0 으로 두지 않고 던진다.
function statNumber(r: StatRow, key: string): number {
  const n = Number(r[key] ?? 0)
  if (!Number.isFinite(n)) throw new Error(`/stats 응답 형식 오류: ${key}`)
  return n
}

/** 여러 id 합계 응답 */
export function parseStatsTotals(json: unknown): CampaignTotals[] {
  return statRows(json).map((r) => ({
    campaignId: statString(r, 'id'),
    clicks: statNumber(r, 'clkCnt'),
    cost: statNumber(r, 'salesAmt'),
    purchaseCount: statNumber(r, 'purchaseCcnt'),
    purchaseAmount: statNumber(r, 'purchaseConvAmt'),
  }))
}

/** 단일 id 일별 응답 */
export function parseStatsDaily(json: unknown): DailyStat[] {
  return statRows(json).map((r) => ({
    date: statString(r, 'dateStart'),
    salesAmt: statNumber(r, 'salesAmt'),
    ccnt: statNumber(r, 'ccnt'),
  }))
}

export function reconcileWarnings(
  stats: CampaignTotals[],
  stored: CampaignTotals[],
  check: 'perf' | 'purchase'
): string[] {
  const byId = new Map(stored.map((s) => [s.campaignId, s]))
  return stats.flatMap((s) => {
    const t = byId.get(s.campaignId) ?? {
      clicks: 0,
      cost: 0,
      purchaseCount: 0,
      purchaseAmount: 0,
    }
    const warn = (label: string, a: number, b: number, tolerance = 0) =>
      Math.abs(a - b) > tolerance ? [`${s.campaignId} ${label} /stats ${a} ≠ 적재 ${b}`] : []
    return check === 'perf'
      ? [
          ...warn('클릭', s.clicks, t.clicks),
          ...warn('비용', s.cost, t.cost, Math.max(10, s.cost * 0.01)),
        ]
      : [
          ...warn('구매건수', s.purchaseCount, t.purchaseCount),
          ...warn('구매금액', s.purchaseAmount, t.purchaseAmount),
        ]
  })
}

export const EXPIRING_DAYS = 7
export type HealthAlert = {
  customerId: string
  reportType: ReportType
  kind: 'MISSING' | 'FAILED_2D' | 'EXPIRING'
  count?: number
}

export function evaluateHealth(now: Date, customerIds: string[], logs: LogState[]): HealthAlert[] {
  const yesterday = addDays(kstToday(now), -1)
  const byKey = new Map(logs.map((l) => [logKey(l), l]))

  return customerIds.flatMap((customerId) =>
    REPORT_TYPES.flatMap((reportType) => {
      const statusOn = (date: string) => byKey.get(logKey({ customerId, date, reportType }))?.status
      const alerts: HealthAlert[] = []
      const last = statusOn(yesterday)
      if (!last || last === 'PENDING') alerts.push({ customerId, reportType, kind: 'MISSING' })
      if (last === 'FAILED' && statusOn(addDays(yesterday, -1)) === 'FAILED')
        alerts.push({ customerId, reportType, kind: 'FAILED_2D' })
      const count = logs.filter((l) => {
        const left = RETENTION_DAYS[reportType] - ageDays(now, l.date)
        return (
          l.customerId === customerId &&
          l.reportType === reportType &&
          (l.status === 'PENDING' || l.status === 'FAILED') &&
          left >= 0 &&
          left <= EXPIRING_DAYS
        )
      }).length
      if (count) alerts.push({ customerId, reportType, kind: 'EXPIRING', count })
      return alerts
    })
  )
}

/** 네이버 호출 1건의 제한 시간 = clamp(남은 시간 − 10초, 1초, 20초) */
export function callTimeoutMs(deadlineMs: number, nowMs: number = Date.now()): number {
  return Math.min(20_000, Math.max(1_000, deadlineMs - nowMs - 10_000))
}

/** 여러 대기열에서 하나씩 번갈아 꺼낸다: [[a1,a2,a3],[b1]] → [a1,b1,a2,a3] */
export function interleave<T>(queues: T[][]): T[] {
  const length = Math.max(0, ...queues.map((q) => q.length))
  return Array.from({ length }, (_, i) =>
    queues.filter((q) => i < q.length).map((q) => q[i])
  ).flat()
}
