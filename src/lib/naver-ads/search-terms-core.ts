/**
 * 검색어 성과 화면 모델: 검색어별 한 행·정렬·페이지·기준 일수 (순수 함수).
 * 필터(brand·campaign·adgroup·q)와 아는 날 제한, Space 격리는 조회하는 쪽 책임.
 */
import type { Coverage } from './coverage'
import {
  addConv,
  addPerf,
  emptyMetrics,
  ratios,
  type ConvInput,
  type Metrics,
  type PerfInput,
  type Ratios,
} from './metrics'
import { shoppingCampaignIds, type EmptyReason, type EntityLite } from './overview-core'
import { PAGE_SIZE, type SearchTermParams } from './view-params'

type TermKey = { customerId: string; searchTerm: string; campaignId: string; adgroupId: string }
export type TermPerf = TermKey & PerfInput // 조회 단계에서 이미 아는 날만 합쳐 온 값
export type TermConv = TermKey & ConvInput
export type SearchTermRow = Metrics &
  Ratios & {
    searchTerm: string
    adgroupCount: number // 이 검색어가 들어온 광고그룹 수
    adgroupName: string | null // 1개일 때만 이름(엔티티 없으면 id)
    partial: boolean
    unknownDays: number // 이 검색어가 들어온 계정들의 수집 안 된 날 수
  }
export type SearchTermsView = {
  range: { from: string; to: string; days: number }
  unsyncedCampaigns: number
  basis: {
    completeDays: number
    totalDays: number // completeDays = 모든 대상 계정이 DATA·ZERO·OFF 인 날짜 수
    unknownDates: string[]
    beforeDates: string[]
    zeroDays: number
    starts: { customerId: string; start: string; name?: string }[] // 기간에 BEFORE 칸이 있는 계정의 검색어 전환 시작일
  }
  rows: SearchTermRow[] // 현재 페이지
  total: number
  page: number
  pageCount: number
  empty: EmptyReason | null
  dataStart: string | null // BEFORE_START 일 때만: 대상 계정 dataStart 중 가장 이른 날
}

type Bucket = { metrics: Metrics; adgroupIds: Set<string>; customerIds: Set<string> }

export function buildSearchTerms(input: {
  range: { from: string; to: string; dates: string[] }
  params: SearchTermParams
  coverage: Coverage
  entities: EntityLite[]
  perf: TermPerf[]
  conv: TermConv[]
  hasAccounts: boolean
  unsyncedCampaigns: number
}): SearchTermsView {
  const { range, params, coverage, entities } = input
  const shopping = shoppingCampaignIds(entities)
  const terms = new Map<string, Bucket>()

  function collect<T extends TermKey>(rows: T[], add: (m: Metrics, r: T) => void): void {
    for (const row of rows) {
      if (!shopping.has(row.campaignId)) continue
      let bucket = terms.get(row.searchTerm)
      if (!bucket) {
        bucket = { metrics: emptyMetrics(), adgroupIds: new Set(), customerIds: new Set() }
        terms.set(row.searchTerm, bucket)
      }
      bucket.adgroupIds.add(row.adgroupId)
      bucket.customerIds.add(row.customerId)
      add(bucket.metrics, row)
    }
  }
  collect(input.perf, addPerf)
  collect(input.conv, addConv)

  // ponytail: 메모리 정렬 — 기간 내 검색어가 2만 개를 넘거나 응답이 1.5초를 넘으면 SQL 집계로 옮긴다
  const sign = params.dir === 'asc' ? 1 : -1
  const sorted = [...terms]
    .map(([searchTerm, bucket]) => ({
      searchTerm,
      bucket,
      values: { ...bucket.metrics, ...ratios(bucket.metrics) },
    }))
    .sort((a, b) => {
      const x = a.values[params.sort]
      const y = b.values[params.sort]
      // null 은 방향과 상관없이 끝
      const order =
        x === null || y === null ? Number(x === null) - Number(y === null) : sign * (x - y)
      return order || a.searchTerm.localeCompare(b.searchTerm, 'ko')
    })

  const total = sorted.length
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const page = Math.min(params.page, pageCount)

  const names = new Map(
    entities.filter((e) => e.type === 'ADGROUP').map((e) => [e.entityId, e.name])
  )
  const rows = sorted
    .slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
    .map(({ searchTerm, bucket, values }): SearchTermRow => {
      const [adgroupId] = bucket.adgroupIds
      const unknown = new Set([...bucket.customerIds].flatMap((id) => coverage.unknownDates(id)))
      return {
        searchTerm,
        ...values,
        adgroupCount: bucket.adgroupIds.size,
        adgroupName: bucket.adgroupIds.size === 1 ? (names.get(adgroupId) ?? adgroupId) : null,
        partial: unknown.size > 0,
        unknownDays: unknown.size,
      }
    })

  const { customerIds } = coverage
  const cells = customerIds.flatMap((id) => range.dates.map((d) => coverage.cell(id, d)))
  const filtered = Boolean(params.brand || params.campaign || params.adgroup)

  function emptyReason(): EmptyReason | null {
    if (!input.hasAccounts) return 'NO_ACCOUNT'
    if (filtered && customerIds.length === 0) return 'NO_MATCH'
    if (total > 0) return null
    if (cells.length > 0 && cells.every((s) => s === 'BEFORE')) return 'BEFORE_START'
    if (cells.every((s) => s === 'UNKNOWN' || s === 'BEFORE')) return 'NOT_COLLECTED'
    if (!cells.some((s) => s === 'DATA' || s === 'ZERO')) return 'NO_ACTIVITY'
    return filtered || params.q ? 'NO_MATCH' : 'NO_SPEND'
  }

  const empty = emptyReason()
  return {
    range: { from: range.from, to: range.to, days: range.dates.length },
    unsyncedCampaigns: input.unsyncedCampaigns,
    basis: {
      // 대상 계정이 없으면 completeDates() 가 모든 날짜를 돌려주므로 0 으로 둔다
      completeDays: customerIds.length ? coverage.completeDates().length : 0,
      totalDays: range.dates.length,
      unknownDates: coverage.unknownDates(),
      beforeDates: coverage.beforeDates(),
      zeroDays: coverage.zeroDates().length,
      starts: [...customerIds].sort().flatMap((customerId) => {
        const start = coverage.convStart(customerId)
        return start && coverage.beforeDates(customerId).length ? [{ customerId, start }] : []
      }),
    },
    rows,
    total,
    page,
    pageCount,
    empty,
    dataStart:
      empty === 'BEFORE_START'
        ? (coverage.customerIds.flatMap((id) => coverage.dataStart(id) ?? []).sort()[0] ?? null)
        : null,
  }
}
