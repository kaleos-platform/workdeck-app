/**
 * 「수집 안 됨」·「노출 없음」·실제 0 판정 (순수 함수, DB·네트워크 없음).
 * 판정 단위는 (계정, 날짜) 칸. 규칙은 docs/plans/2027-01-01-naver-ads-p1b.md 「없음과 0 규칙」.
 */
import {
  HEAL_DAYS,
  REPORT_TYPES,
  RETENTION_DAYS,
  addDays,
  kstToday,
  withinRetention,
  type CollectStatus,
  type ReportType,
} from './plan'

export type LogRow = {
  customerId: string
  date: string
  reportType: ReportType
  status: CollectStatus
}
export type AccountRow = {
  customerId: string
  backfillStartedAt: Date | null
  backfillDoneAt: Date | null
}
export type CellState = 'DATA' | 'ZERO' | 'OFF' | 'UNKNOWN' | 'BEFORE'
export type ConvReport = 'AD_CONVERSION' | 'SHOPPINGKEYWORD_CONVERSION_DETAIL'
export type Coverage = {
  customerIds: string[] // 대상 계정
  dates: string[]
  cell(customerId: string, date: string): CellState
  /** DATA·ZERO·OFF 인 날짜(계정별) — 조회 조건과 합산에 쓴다 */
  knownDates(customerId: string): string[]
  /** 대상 계정을 합친 날짜 상태. 우선순위 UNKNOWN > BEFORE > DATA > ZERO > OFF */
  dayState(date: string): CellState
  unknownDates(customerId?: string): string[] // UNKNOWN 칸이 있는 날짜(중복 없이 오름차순)
  beforeDates(customerId?: string): string[]
  zeroDates(): string[] // ZERO 칸이 있는 날짜
  completeDates(): string[] // 모든 대상 계정이 DATA·ZERO·OFF 인 날짜
  /** 그 계정의 conv 보고서 수집 가능 시작일 = addDays(doneDay, -RETENTION_DAYS[conv]). 백필 미완료면 null */
  convStart(customerId: string): string | null
  /** 그 계정의 성과·conv 가 모두 남는 첫 날 = addDays(doneDay, -둘 중 짧은 보관일). 백필 미완료면 null */
  dataStart(customerId: string): string | null
}

const PERF: ReportType = 'SHOPPINGKEYWORD_DETAIL'
const DAY_PRIORITY: CellState[] = ['UNKNOWN', 'BEFORE', 'DATA', 'ZERO', 'OFF']

type LogKey = { customerId: string; date: string; reportType: ReportType }
const logKey = (l: LogKey) => `${l.customerId}|${l.date}|${l.reportType}`
const statusMap = (logs: LogRow[]) => new Map(logs.map((l) => [logKey(l), l.status]))

type ReportState = 'DATA' | 'NONE' | 'UNKNOWN' | 'BEFORE' | 'ZERO'

/** 보고서 하나의 날짜 상태. 위에서부터 먼저 맞는 줄 */
function reportState(
  account: AccountRow | undefined,
  logs: Map<string, CollectStatus>,
  customerId: string,
  date: string,
  reportType: ReportType
): ReportState {
  const status = logs.get(logKey({ customerId, date, reportType }))
  if (status === 'OK') return 'DATA'
  if (status === 'NONE') return 'NONE'
  if (status) return 'UNKNOWN' // FAILED·PENDING
  if (!account?.backfillStartedAt || !account.backfillDoneAt) return 'UNKNOWN'
  if (date >= kstToday(account.backfillStartedAt)) return 'UNKNOWN' // 매일 수집이 일지를 만들었어야 한다
  if (!withinRetention(account.backfillDoneAt, date, reportType)) return 'BEFORE'
  if (REPORT_TYPES.some((t) => logs.has(logKey({ customerId, date, reportType: t }))))
    return 'UNKNOWN'
  return 'ZERO' // 백필이 광고비 0·전환 0 을 확인하고 건너뛴 날
}

export function buildCoverage(input: {
  logs: LogRow[] // 기간 안 일지, 보고서 3종 전부(ZERO 판정에 필요)
  unsyncedCells?: { customerId: string; date: string }[] // 캠페인 엔티티 없는 행이 있는 칸 → UNKNOWN
  accounts: AccountRow[]
  customerIds: string[]
  dates: string[]
  conv: ConvReport
}): Coverage {
  const { customerIds, dates, conv } = input
  const logs = statusMap(input.logs)
  const accounts = new Map(input.accounts.map((a) => [a.customerId, a]))
  const unsynced = new Set((input.unsyncedCells ?? []).map((c) => `${c.customerId}|${c.date}`))

  function cell(customerId: string, date: string): CellState {
    if (unsynced.has(`${customerId}|${date}`)) return 'UNKNOWN'
    // 명시 실패 일지는 BEFORE 추론보다 항상 우선한다
    const failed = [PERF, conv].some((reportType) => {
      const s = logs.get(logKey({ customerId, date, reportType }))
      return s === 'FAILED' || s === 'PENDING'
    })
    if (failed) return 'UNKNOWN'
    const account = accounts.get(customerId)
    const p = reportState(account, logs, customerId, date, PERF)
    const c = reportState(account, logs, customerId, date, conv)
    if (p === 'BEFORE' || c === 'BEFORE') return 'BEFORE'
    if (p === 'UNKNOWN' || c === 'UNKNOWN') return 'UNKNOWN'
    if (p === 'ZERO' && c === 'ZERO') return 'ZERO'
    return p === 'NONE' ? 'OFF' : 'DATA'
  }

  const datesWhere = (state: CellState, customerId?: string) => {
    const ids = customerId ? [customerId] : customerIds
    return dates.filter((d) => ids.some((id) => cell(id, d) === state)).sort()
  }
  const known = (customerId: string, date: string) => {
    const s = cell(customerId, date)
    return s !== 'UNKNOWN' && s !== 'BEFORE'
  }

  return {
    customerIds,
    dates,
    cell,
    knownDates: (customerId) => dates.filter((d) => known(customerId, d)),
    dayState: (date) => {
      const states = new Set(customerIds.map((id) => cell(id, date)))
      return DAY_PRIORITY.find((s) => states.has(s)) ?? 'UNKNOWN'
    },
    unknownDates: (customerId) => datesWhere('UNKNOWN', customerId),
    beforeDates: (customerId) => datesWhere('BEFORE', customerId),
    zeroDates: () => datesWhere('ZERO'),
    completeDates: () => dates.filter((d) => customerIds.every((id) => known(id, d))),
    convStart: (customerId) => {
      const done = accounts.get(customerId)?.backfillDoneAt
      return done ? addDays(kstToday(done), -RETENTION_DAYS[conv]) : null
    },
    dataStart: (customerId) => {
      const done = accounts.get(customerId)?.backfillDoneAt
      const days = Math.min(RETENTION_DAYS[PERF], RETENTION_DAYS[conv])
      return done ? addDays(kstToday(done), -days) : null
    },
  }
}

export type CollectionStatus = {
  lastCollectedDate: string | null // OK·NONE 일지가 있는 가장 최근 날짜
  missingRecent: string[] // 어제부터 7일 중 보고서 3종 가운데 하나라도 UNKNOWN 인 날짜
  /** null = 모든 계정 backfillDoneAt 있음 + 7일 창 밖 보관 한도 안 PENDING·FAILED 0. 공백은 gaps 로 따로 알린다 */
  backfill: { done: number; total: number } | null
  retrying: number // 7일 창 밖 · 보관 한도 안 FAILED 일지의 날짜 수(수집 cron 이 하루 1회 재시도)
  /** 일지 자체가 없는 공백: backfillDoneAt 있는 계정의 [startDay, 어제-7] × 보고서 3종 중 일지 없음 + 보관 한도 안. 날짜 수. 수집 cron 은 7일 창만 채워서 자동 복구되지 않는다 */
  gaps: number
  lost: number // 보관 한도가 지난 FAILED·PENDING 일지 + 보관 한도가 지난 무일지 공백의 날짜 수(다시 받을 수 없음)
  termConvStarts: { customerId: string; start: string; name?: string }[] // 백필 끝난 계정의 검색어 전환 시작일
}

/** 캠페인 엔티티(유형 무관)가 없는 campaignId 를 가진 행의 칸과 그 캠페인 수 */
export function findUnsynced(
  rows: { customerId: string; date: string; campaignId: string }[],
  knownCampaignIds: Set<string>
): { cells: { customerId: string; date: string }[]; campaigns: number } {
  const unknown = rows.filter((r) => !knownCampaignIds.has(r.campaignId))
  const cells = new Map(
    unknown.map((r) => [`${r.customerId}|${r.date}`, { customerId: r.customerId, date: r.date }])
  )
  return { cells: [...cells.values()], campaigns: new Set(unknown.map((r) => r.campaignId)).size }
}

export function buildCollectionStatus(input: {
  now: Date
  accounts: AccountRow[]
  recentLogs: LogRow[] // 어제부터 7일치
  lastCollectedDate: string | null
  oldDoneCount: number // 7일 창 밖 OK·NONE 일지 수
  oldOpenLogs: LogRow[] // 7일 창 밖 FAILED·PENDING 일지
  /** 가장 이른 startDay 부터 어제-7 까지 존재하는 일지의 키(상태 무관) — 무일지 공백 계산용 */
  dailyLogKeys: LogKey[]
}): CollectionStatus {
  const { now, accounts, oldDoneCount, oldOpenLogs } = input
  const yesterday = addDays(kstToday(now), -1)
  const recent = statusMap(input.recentLogs)
  const window = Array.from({ length: HEAL_DAYS }, (_, i) =>
    addDays(yesterday, i - (HEAL_DAYS - 1))
  )

  const missingRecent = window.filter((date) =>
    accounts.some((a) =>
      REPORT_TYPES.some((t) => reportState(a, recent, a.customerId, date, t) === 'UNKNOWN')
    )
  )

  const retrying = new Set<string>()
  const gaps = new Set<string>()
  const lost = new Set<string>()
  let open = 0
  for (const l of oldOpenLogs) {
    if (!withinRetention(now, l.date, l.reportType)) {
      lost.add(l.date)
      continue
    }
    open++
    if (l.status === 'FAILED') retrying.add(l.date)
  }

  const existing = new Set(input.dailyLogKeys.map(logKey))
  const gapEnd = addDays(yesterday, -HEAL_DAYS)
  for (const { customerId, backfillStartedAt, backfillDoneAt } of accounts) {
    if (!backfillStartedAt || !backfillDoneAt) continue
    for (let date = kstToday(backfillStartedAt); date <= gapEnd; date = addDays(date, 1)) {
      for (const reportType of REPORT_TYPES) {
        if (existing.has(logKey({ customerId, date, reportType }))) continue
        const target = withinRetention(now, date, reportType) ? gaps : lost
        target.add(date)
      }
    }
  }

  const filling = open > 0 || accounts.some((a) => !a.backfillDoneAt)
  return {
    lastCollectedDate: input.lastCollectedDate,
    missingRecent,
    backfill: filling ? { done: oldDoneCount, total: oldDoneCount + open } : null,
    retrying: retrying.size,
    gaps: gaps.size,
    lost: lost.size,
    termConvStarts: accounts.flatMap((a) =>
      a.backfillDoneAt
        ? [
            {
              customerId: a.customerId,
              start: addDays(
                kstToday(a.backfillDoneAt),
                -RETENTION_DAYS.SHOPPINGKEYWORD_CONVERSION_DETAIL
              ),
            },
          ]
        : []
    ),
  }
}

export type ConnectionStatus =
  | { state: 'NO_CREDENTIAL' }
  | { state: 'FAILED' }
  | { state: 'CHECKING' }
  | { state: 'OK'; accounts: number; shoppingCampaigns: number; verifiedDate: string }

/** 저장된 점검 결과만으로 판정한다(점검을 부르지 않음). lastError 는 보고서 실패 등이라 보지 않는다 */
export function buildConnectionStatus(input: {
  credential: {
    healthError: string | null
    lastVerifiedAt: Date | null
    customerIds: string[]
  } | null
  campaigns: { customerId: string; campaignType: string | null }[]
}): ConnectionStatus {
  const { credential, campaigns } = input
  if (!credential) return { state: 'NO_CREDENTIAL' }
  if (credential.healthError) return { state: 'FAILED' }
  if (!credential.lastVerifiedAt) return { state: 'CHECKING' }
  const ids = new Set(credential.customerIds)
  return {
    state: 'OK',
    accounts: ids.size,
    shoppingCampaigns: campaigns.filter(
      (c) => c.campaignType === 'SHOPPING' && ids.has(c.customerId)
    ).length,
    verifiedDate: kstToday(credential.lastVerifiedAt),
  }
}
