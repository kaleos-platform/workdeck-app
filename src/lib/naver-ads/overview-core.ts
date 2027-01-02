/**
 * 개요 화면 모델: 지표 합계·일별 추이·캠페인/광고그룹 표 (순수 함수).
 * 칸 상태 규칙은 coverage.ts, 조회·Space 격리는 호출하는 쪽 책임.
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

export type EntityLite = {
  customerId: string
  type: 'CAMPAIGN' | 'ADGROUP'
  entityId: string
  campaignType: string | null // CAMPAIGN 만: 'SHOPPING' · 'WEB_SITE' …
  parentId: string | null
  name: string
  brandKey: string | null
  channelKey: string | null
}
type Key = { customerId: string; date: string; campaignId: string; adgroupId: string }
export type PerfDay = Key & PerfInput
export type ConvDay = Key & ConvInput
export type EmptyReason =
  | 'NO_ACCOUNT'
  | 'BEFORE_START'
  | 'NOT_COLLECTED'
  | 'NO_ACTIVITY'
  | 'NO_SPEND'
  | 'NO_MATCH'
type RowCoverage = { partial: boolean; unknownDays: number }
export type AdgroupRow = Metrics &
  Ratios &
  RowCoverage & { id: string; name: string; brandKey: string | null; brandLabel: string | null }
export type CampaignRow = Metrics &
  Ratios &
  RowCoverage & { id: string; name: string; adgroups: AdgroupRow[] }
export type DailyPoint = {
  date: string
  state: 'DATA' | 'ZERO' | 'OFF' | 'UNKNOWN'
  cost: number | null
  purchaseAmount: number | null
  purchaseRoas: number | null
  before?: true // 보관 시작 전(state 는 UNKNOWN)
  partial?: true // UNKNOWN·BEFORE 날인데 아는 계정이 있어 합계에는 들어간다
}
export type BrandOption = { key: string; label: string }
export type OverviewView = {
  range: { from: string; to: string; days: number }
  brands: BrandOption[]
  totals: (Metrics & Ratios) | null // null = DATA·ZERO 칸도 전환 행도 없음
  unknownDates: string[]
  zeroDates: string[] // 광고비·구매 0 확인, 노출 수 미확인인 날
  unsyncedCampaigns: number // 캠페인 엔티티가 없어 뺀 캠페인 수(성과·전환 행 기준)
  daily: DailyPoint[]
  campaigns: CampaignRow[] // 광고비 내림차순, 광고그룹도 같음
  empty: EmptyReason | null
  dataStart: string | null // BEFORE_START 일 때만: 대상 계정 dataStart 중 가장 이른 날
}

/** type CAMPAIGN 이고 campaignType === 'SHOPPING' 인 캠페인 id. 성과·전환 행 모두 이 집합에 있는 campaignId 만 쓴다 */
export function shoppingCampaignIds(entities: EntityLite[]): Set<string> {
  return new Set(
    entities
      .filter((e) => e.type === 'CAMPAIGN' && e.campaignType === 'SHOPPING')
      .map((e) => e.entityId)
  )
}

/** brand 필터에 맞는 광고그룹 id 와 그 계정. brand 가 null 이면 전체 */
export function scopeByBrand(
  entities: EntityLite[],
  brand: string | null
): { adgroupIds: Set<string> | null; customerIds: Set<string> | null } {
  if (!brand) return { adgroupIds: null, customerIds: null }
  const matched = entities.filter((e) => e.type === 'ADGROUP' && e.brandKey === brand)
  return {
    adgroupIds: new Set(matched.map((e) => e.entityId)),
    customerIds: new Set(matched.map((e) => e.customerId)),
  }
}

/** 광고그룹의 brandKey 목록(key 오름차순). 라벨 = channelKey 에서 ` (https://…)` 를 뗀 값, 없으면 brandKey */
export function brandOptions(entities: EntityLite[]): BrandOption[] {
  const labels = new Map<string, string>()
  for (const e of entities) {
    if (e.type !== 'ADGROUP' || !e.brandKey) continue
    const label = e.channelKey?.replace(/\s*\(https?:\/\/[^)]*\)\s*$/, '').trim()
    if (label) labels.set(e.brandKey, label)
    else if (!labels.has(e.brandKey)) labels.set(e.brandKey, e.brandKey)
  }
  return [...labels]
    .map(([key, label]) => ({ key, label }))
    .sort((a, b) => a.key.localeCompare(b.key))
}

type Bucket = { metrics: Metrics; customerIds: Set<string> }
type CampaignBucket = Bucket & { adgroups: Map<string, Bucket> }

const newBucket = (): Bucket => ({ metrics: emptyMetrics(), customerIds: new Set() })
const withRatios = (m: Metrics) => ({ ...m, ...ratios(m) })
const byCost = (a: Metrics, b: Metrics) => b.cost - a.cost

function getOr<T>(map: Map<string, T>, key: string, create: () => T): T {
  let value = map.get(key)
  if (value === undefined) map.set(key, (value = create()))
  return value
}

export function buildOverview(input: {
  range: { from: string; to: string; dates: string[] }
  brand: string | null
  coverage: Coverage
  entities: EntityLite[]
  perf: PerfDay[]
  conv: ConvDay[]
  hasAccounts: boolean
  unsyncedCampaigns: number // findUnsynced 결과(조회 단계에서 계산해 coverage 에도 반영돼 있다)
}): OverviewView {
  const { range, brand, coverage, entities } = input
  const shopping = shoppingCampaignIds(entities)
  const scope = scopeByBrand(entities, brand)
  const brands = brandOptions(entities)

  const total = emptyMetrics()
  const days = new Map<string, Metrics>()
  const campaigns = new Map<string, CampaignBucket>()

  function collect<T extends Key>(rows: T[], add: (m: Metrics, r: T) => void): number {
    let used = 0
    for (const row of rows) {
      if (!shopping.has(row.campaignId)) continue
      if (scope.adgroupIds && !scope.adgroupIds.has(row.adgroupId)) continue
      const state = coverage.cell(row.customerId, row.date)
      if (state === 'UNKNOWN' || state === 'BEFORE') continue
      const campaign = getOr(campaigns, row.campaignId, () => ({
        ...newBucket(),
        adgroups: new Map<string, Bucket>(),
      }))
      const adgroup = getOr(campaign.adgroups, row.adgroupId, newBucket)
      campaign.customerIds.add(row.customerId)
      adgroup.customerIds.add(row.customerId)
      for (const m of [
        total,
        getOr(days, row.date, emptyMetrics),
        campaign.metrics,
        adgroup.metrics,
      ])
        add(m, row)
      used++
    }
    return used
  }
  collect(input.perf, addPerf)
  const convRows = collect(input.conv, addConv)

  const names = new Map(entities.map((e) => [`${e.type}|${e.entityId}`, e]))
  const brandLabels = new Map(brands.map((b) => [b.key, b.label]))
  const rowCoverage = ({ customerIds }: Bucket): RowCoverage => {
    const unknown = new Set([...customerIds].flatMap((id) => coverage.unknownDates(id)))
    return { partial: unknown.size > 0, unknownDays: unknown.size }
  }

  const campaignRows: CampaignRow[] = [...campaigns]
    .map(([id, bucket]) => ({
      id,
      name: names.get(`CAMPAIGN|${id}`)?.name ?? id,
      ...withRatios(bucket.metrics),
      ...rowCoverage(bucket),
      adgroups: [...bucket.adgroups]
        .map(([adgroupId, group]) => {
          const entity = names.get(`ADGROUP|${adgroupId}`)
          const brandKey = entity?.brandKey ?? null
          return {
            id: adgroupId,
            name: entity?.name ?? adgroupId,
            brandKey,
            brandLabel: brandKey ? (brandLabels.get(brandKey) ?? brandKey) : null,
            ...withRatios(group.metrics),
            ...rowCoverage(group),
          }
        })
        .sort(byCost),
    }))
    .sort(byCost)

  const daily: DailyPoint[] = range.dates.map((date) => {
    const state = coverage.dayState(date)
    if (state === 'UNKNOWN' || state === 'BEFORE') {
      const partial = coverage.customerIds.some((id) => {
        const cell = coverage.cell(id, date)
        return cell !== 'UNKNOWN' && cell !== 'BEFORE'
      })
      return {
        date,
        state: 'UNKNOWN',
        cost: null,
        purchaseAmount: null,
        purchaseRoas: null,
        ...(state === 'BEFORE' && { before: true as const }),
        ...(partial && { partial: true as const }),
      }
    }
    const m = days.get(date) ?? emptyMetrics()
    return {
      date,
      state,
      cost: state === 'OFF' ? null : m.cost,
      purchaseAmount: m.purchaseAmount,
      purchaseRoas: ratios(m).purchaseRoas,
    }
  })

  const cells = coverage.customerIds.flatMap((id) => range.dates.map((d) => coverage.cell(id, d)))
  const hasCollected = cells.some((s) => s === 'DATA' || s === 'ZERO')
  const totals = hasCollected || convRows > 0 ? withRatios(total) : null

  function emptyReason(): EmptyReason | null {
    if (!input.hasAccounts) return 'NO_ACCOUNT'
    if (scope.customerIds?.size === 0) return 'NO_MATCH'
    if (cells.length > 0 && cells.every((s) => s === 'BEFORE')) return 'BEFORE_START'
    if (cells.every((s) => s === 'UNKNOWN' || s === 'BEFORE')) return 'NOT_COLLECTED'
    if (!totals) return 'NO_ACTIVITY'
    if (campaignRows.length === 0) return brand ? 'NO_MATCH' : 'NO_SPEND'
    return null
  }

  const empty = emptyReason()
  return {
    range: { from: range.from, to: range.to, days: range.dates.length },
    brands,
    totals,
    unknownDates: coverage.unknownDates(),
    zeroDates: coverage.zeroDates(),
    unsyncedCampaigns: input.unsyncedCampaigns,
    daily,
    campaigns: campaignRows,
    empty,
    dataStart:
      empty === 'BEFORE_START'
        ? (coverage.customerIds.flatMap((id) => coverage.dataStart(id) ?? []).sort()[0] ?? null)
        : null,
  }
}
