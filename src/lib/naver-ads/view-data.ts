/**
 * 개요·검색어 성과 화면 조회 (Prisma). 모든 조회는 spaceId 범위, 계산은 순수 함수에 맡긴다.
 * spaceId 는 호출하는 page 가 resolveDeckContext 에서 얻은 값이어야 한다.
 */
import 'server-only'
import { prisma } from '@/lib/prisma'
import {
  buildCollectionStatus,
  buildConnectionStatus,
  buildCoverage,
  findUnsynced,
  type CollectionStatus,
  type ConnectionStatus,
  type ConvReport,
} from './coverage'
import {
  brandOptions,
  buildOverview,
  scopeByBrand,
  shoppingCampaignIds,
  type BrandOption,
  type EmptyReason,
  type EntityLite,
  type OverviewView,
} from './overview-core'
import { addDays, HEAL_DAYS, kstToday, ymdToDate } from './plan'
import { buildSearchTerms, type SearchTermsView } from './search-terms-core'
import {
  dateRange,
  makePeriod,
  yesterdayKst,
  type Period,
  type SearchTermParams,
  type ViewParams,
} from './view-params'

export type OverviewPage = {
  view: OverviewView
  status: CollectionStatus
  connection: ConnectionStatus
  lastActive: Period | null // 빈 화면에서 안내할 마지막 광고 기간
}
export type SearchTermsPage = {
  view: SearchTermsView
  status: CollectionStatus
  connection: ConnectionStatus
  brands: BrandOption[]
  campaigns: { id: string; name: string }[]
  adgroups: { id: string; name: string; campaignId: string | null }[]
  lastActive: Period | null
}

const ymd = (d: Date) => d.toISOString().slice(0, 10)
const toDay = <T extends { date: Date }>(row: T) => ({ ...row, date: ymd(row.date) })
const PERF_SUM = { impressions: true, clicks: true, cost: true } as const
const CONV_SUM = { convCount: true, convAmount: true } as const
// 조회된 행은 수집된 날의 값이라 _sum 의 null 은 0 이 맞다
type PerfSum = { impressions: number | null; clicks: number | null; cost: number | null }
type ConvSum = { convCount: number | null; convAmount: number | null }
const perfValues = (s: PerfSum) => ({
  impressions: s.impressions ?? 0,
  clicks: s.clicks ?? 0,
  cost: s.cost ?? 0,
})
const convValues = (s: ConvSum) => ({
  convCount: s.convCount ?? 0,
  convAmount: s.convAmount ?? 0,
})

/** Json config.customers(브랜드→계정) 를 계정 ID → 브랜드 키로. 모양이 다르면 {} */
function configAccountNames(config: unknown): Record<string, string> {
  const customers = (config as { customers?: unknown } | null)?.customers
  if (!customers || typeof customers !== 'object' || Array.isArray(customers)) return {}
  return Object.fromEntries(
    Object.entries(customers).flatMap(([brand, id]) =>
      typeof id === 'string' ? [[id, brand]] : []
    )
  )
}

/** 안내 줄의 계정 표시: 연결할 때 입력한 브랜드 키, 없으면 계정 ID */
const withNames = <T extends { customerId: string }>(rows: T[], names: Record<string, string>) =>
  rows.map((r) => ({ ...r, name: names[r.customerId] ?? r.customerId }))

/** 계정·엔티티·일지·연결 상태 조회, 대상 계정, 수집 상태 */
async function loadBase(
  spaceId: string,
  params: ViewParams & { campaign?: string | null; adgroup?: string | null },
  now: Date
) {
  const range = dateRange(params.period)
  const yesterday = yesterdayKst(now)
  const recentFrom = addDays(yesterday, 1 - HEAL_DAYS)
  const logSelect = { customerId: true, date: true, reportType: true, status: true } as const

  const [accounts, entityRows, logRows, lastLog, oldDoneCount, oldOpenRows, credential] =
    await Promise.all([
      prisma.naverAdAccountState.findMany({ where: { spaceId } }),
      prisma.naverAdEntity.findMany({
        where: { spaceId, type: { in: ['CAMPAIGN', 'ADGROUP'] } },
        select: {
          customerId: true,
          type: true,
          entityId: true,
          parentId: true,
          name: true,
          brandKey: true,
          channelKey: true,
          campaignType: true,
        },
      }),
      // 기간 일지 + 최근 7일 일지. 보고서 3종 전부여야 ZERO 판정이 맞다
      prisma.naverAdCollectionLog.findMany({
        where: {
          spaceId,
          OR: [
            { date: { gte: ymdToDate(range.from), lte: ymdToDate(range.to) } },
            { date: { gte: ymdToDate(recentFrom), lte: ymdToDate(yesterday) } },
          ],
        },
        select: logSelect,
      }),
      prisma.naverAdCollectionLog.findFirst({
        where: { spaceId, status: { in: ['OK', 'NONE'] } },
        orderBy: { date: 'desc' },
        select: { date: true },
      }),
      prisma.naverAdCollectionLog.count({
        where: { spaceId, date: { lt: ymdToDate(recentFrom) }, status: { in: ['OK', 'NONE'] } },
      }),
      prisma.naverAdCollectionLog.findMany({
        where: {
          spaceId,
          date: { lt: ymdToDate(recentFrom) },
          status: { in: ['FAILED', 'PENDING'] },
        },
        select: logSelect,
      }),
      // 비밀값 컬럼은 고르지 않는다
      prisma.spaceCredential.findUnique({
        where: { spaceId_provider: { spaceId, provider: 'naver-searchad' } },
        select: { healthError: true, lastVerifiedAt: true, config: true },
      }),
    ])
  // type 은 where 에서 CAMPAIGN·ADGROUP 로 좁혔다
  const entities = entityRows as EntityLite[]

  let targets = accounts.map((a) => a.customerId)
  const keep = (ids: Set<string>) => {
    targets = targets.filter((id) => ids.has(id))
  }
  const ownerOf = (type: EntityLite['type'], entityId: string) =>
    new Set(
      entities.filter((e) => e.type === type && e.entityId === entityId).map((e) => e.customerId)
    )
  const brand = scopeByBrand(entities, params.brand)
  if (brand.customerIds) keep(brand.customerIds)
  if (params.campaign) keep(ownerOf('CAMPAIGN', params.campaign))
  if (params.adgroup) {
    keep(ownerOf('ADGROUP', params.adgroup))
    if (brand.adgroupIds && !brand.adgroupIds.has(params.adgroup)) targets = []
  }

  return {
    range,
    yesterday,
    recentFrom,
    accounts,
    entities,
    targets,
    brandAdgroupIds: brand.adgroupIds,
    accountNames: configAccountNames(credential?.config),
    // 화면 필터(targets)와 무관하게 config 의 계정 전체 기준
    connection: buildConnectionStatus({
      credential: credential && {
        ...credential,
        customerIds: Object.keys(configAccountNames(credential.config)),
      },
      campaigns: entities.filter((e) => e.type === 'CAMPAIGN'),
    }),
    logs: logRows.map(toDay),
    // 유형 무관 전체 캠페인. SHOPPING 만 넣으면 WEB_SITE 행이 전부 미동기화가 된다
    campaignIds: new Set(entities.filter((e) => e.type === 'CAMPAIGN').map((e) => e.entityId)),
    statusInput: {
      now,
      accounts,
      lastCollectedDate: lastLog ? ymd(lastLog.date) : null,
      oldDoneCount,
      oldOpenLogs: oldOpenRows.map(toDay),
    },
  }
}
type Base = Awaited<ReturnType<typeof loadBase>>

/** 수집 상태는 화면 기간과 무관하게 최근 7일 일지로 판정한다 */
const collectionStatus = (
  base: Base,
  dailyLogKeys: Awaited<ReturnType<typeof loadDailyLogKeys>>
) => {
  const status = buildCollectionStatus({
    ...base.statusInput,
    recentLogs: base.logs.filter((l) => l.date >= base.recentFrom),
    dailyLogKeys,
  })
  return { ...status, termConvStarts: withNames(status.termConvStarts, base.accountNames) }
}

/** 무일지 공백 계산용 키: 가장 이른 startDay 부터 어제-7 까지 */
async function loadDailyLogKeys(spaceId: string, { accounts, yesterday }: Base) {
  const starts = accounts.flatMap((a) =>
    a.backfillStartedAt && a.backfillDoneAt ? [kstToday(a.backfillStartedAt)] : []
  )
  const from = starts.sort()[0]
  const to = addDays(yesterday, -HEAL_DAYS)
  if (!from || from > to) return []
  // ponytail: 계정 2개 기준 1년에 약 2,200행 — 느려지면 날짜별 count 로 바꾼다
  const rows = await prisma.naverAdCollectionLog.findMany({
    where: { spaceId, date: { gte: ymdToDate(from), lte: ymdToDate(to) } },
    select: { customerId: true, date: true, reportType: true },
  })
  return rows.map(toDay)
}

function coverageFor(
  base: Base,
  conv: ConvReport,
  rows: { customerId: string; date: string; campaignId: string }[]
) {
  const unsynced = findUnsynced(
    rows.filter((r) => base.targets.includes(r.customerId)),
    base.campaignIds
  )
  const coverage = buildCoverage({
    logs: base.logs,
    unsyncedCells: unsynced.cells,
    accounts: base.accounts,
    customerIds: base.targets,
    dates: base.range.dates,
    conv,
  })
  return { coverage, unsyncedCampaigns: unsynced.campaigns }
}

/** 미동기화 칸 확인용: 검색어 성과·전환에 나온 (계정, 날짜, 캠페인) */
async function loadTermCells(spaceId: string, { accounts, range }: Base, conv: ConvReport) {
  if (!accounts.length) return []
  const where = { spaceId, date: { gte: ymdToDate(range.from), lte: ymdToDate(range.to) } }
  const by = ['customerId', 'date', 'campaignId'] as const
  const [perf, convRows] = await Promise.all([
    prisma.naverAdSearchTermDaily.groupBy({ by: [...by], where }),
    prisma.naverAdConversionDaily.groupBy({
      by: [...by],
      where: { ...where, reportType: conv },
    }),
  ])
  return [...perf, ...convRows].map(toDay)
}

type Scope = {
  spaceId: string
  campaignId: { in: string[] }
  adgroupId: string | { in: string[] } | undefined
}

/** 후보 기간에 화면이 표시할 수 있는(DATA·ZERO 칸) 성과 행이 있는가. 칸 판정은 화면과 같은 coverageFor */
async function hasDisplayableCell(
  spaceId: string,
  base: Base,
  conv: ConvReport,
  scope: Scope,
  candidate: Period
) {
  const range = dateRange(candidate)
  const logRows = await prisma.naverAdCollectionLog.findMany({
    where: { spaceId, date: { gte: ymdToDate(range.from), lte: ymdToDate(range.to) } },
    select: { customerId: true, date: true, reportType: true, status: true },
  })
  const next = { ...base, range, logs: logRows.map(toDay) }
  const { coverage } = coverageFor(next, conv, await loadTermCells(spaceId, next, conv))
  const OR = base.targets.flatMap((customerId) => {
    const dates = range.dates.filter((date) => {
      const state = coverage.cell(customerId, date)
      return state === 'DATA' || state === 'ZERO'
    })
    return dates.length ? [{ customerId, date: { in: dates.map(ymdToDate) } }] : []
  })
  if (!OR.length) return false
  const row = await prisma.naverAdSearchTermDaily.findFirst({
    where: { ...scope, OR },
    select: { date: true },
  })
  return row !== null
}

/** 빈 이유가 「기간에 광고가 없음」일 수 있는 화면만. 광고일은 q 를 무시하는데 링크는 q 를 유지하므로 q 가 있으면 찾지 않는다 */
const wantsLastActive = (empty: EmptyReason | null, q = '') =>
  !q &&
  (empty === 'NO_ACTIVITY' ||
    empty === 'NO_SPEND' ||
    empty === 'BEFORE_START' ||
    empty === 'NO_MATCH')

/**
 * 마지막 광고일에서 끝나는 최대 30일(앞쪽 빈 날은 자름). 광고일 = 화면 범위의 성과 행이 있는 날(q 무시).
 * floor = 계정별 가장 이른 조회 날짜, null 이면 그 계정은 뺀다
 */
async function loadLastActive(
  spaceId: string,
  base: Base,
  conv: ConvReport,
  filter: { campaign?: string | null; adgroup?: string | null },
  floor: (customerId: string) => string | null
): Promise<Period | null> {
  const shopping = [...shoppingCampaignIds(base.entities)].filter(
    (id) => !filter.campaign || id === filter.campaign
  )
  const floors = base.targets.flatMap((customerId) => {
    const gte = floor(customerId)
    return gte && gte <= base.yesterday ? [{ customerId, gte }] : []
  })
  if (!shopping.length || !floors.length) return null
  const scope: Scope = {
    spaceId,
    campaignId: { in: shopping },
    adgroupId:
      filter.adgroup ?? (base.brandAdgroupIds ? { in: [...base.brandAdgroupIds] } : undefined),
  }
  // 계정별 1건씩(unique 인덱스 spaceId·customerId·date 앞부분을 탄다)
  const edge = async (order: 'asc' | 'desc', range: (gte: string) => [string, string] | null) =>
    (
      await Promise.all(
        floors.map(({ customerId, gte }) => {
          const r = range(gte)
          return r
            ? prisma.naverAdSearchTermDaily.findFirst({
                where: {
                  ...scope,
                  customerId,
                  date: { gte: ymdToDate(r[0]), lte: ymdToDate(r[1]) },
                },
                orderBy: { date: order },
                select: { date: true },
              })
            : null
        })
      )
    ).flatMap((row) => (row ? [ymd(row.date)] : []))

  const last = (await edge('desc', (gte) => [gte, base.yesterday])).sort().at(-1)
  if (!last) return null
  if (last >= base.range.from && last <= base.range.to) return null // 빈 이유가 광고 부재가 아니다
  const lo = addDays(last, -29)
  const starts = await edge('asc', (gte) => {
    const from = gte > lo ? gte : lo
    return from <= last ? [from, last] : null
  })
  const candidate = makePeriod(starts.sort()[0] ?? last, last, base.yesterday)
  return (await hasDisplayableCell(spaceId, base, conv, scope, candidate)) ? candidate : null
}

export async function loadOverview(
  spaceId: string,
  params: ViewParams,
  now: Date
): Promise<OverviewPage> {
  const base = await loadBase(spaceId, params, now)
  const { range, targets } = base
  const where = {
    spaceId,
    customerId: { in: targets },
    date: { gte: ymdToDate(range.from), lte: ymdToDate(range.to) },
  }
  const by = ['customerId', 'date', 'campaignId', 'adgroupId'] as const

  const [dailyLogKeys, perfRows, convRows] = await Promise.all([
    loadDailyLogKeys(spaceId, base),
    targets.length
      ? prisma.naverAdSearchTermDaily.groupBy({ by: [...by], where, _sum: PERF_SUM })
      : [],
    targets.length
      ? prisma.naverAdConversionDaily.groupBy({
          by: [...by, 'convMethod', 'convType'],
          where: { ...where, reportType: 'AD_CONVERSION' },
          _sum: CONV_SUM,
        })
      : [],
  ])
  const perf = perfRows.map(({ _sum, ...key }) => ({ ...toDay(key), ...perfValues(_sum) }))
  const conv = convRows.map(({ _sum, ...key }) => ({ ...toDay(key), ...convValues(_sum) }))
  const { coverage, unsyncedCampaigns } = coverageFor(base, 'AD_CONVERSION', [...perf, ...conv])

  const view = buildOverview({
    range,
    brand: params.brand,
    coverage,
    entities: base.entities,
    perf,
    conv,
    hasAccounts: base.accounts.length > 0,
    unsyncedCampaigns,
  })

  return {
    view,
    status: collectionStatus(base, dailyLogKeys),
    connection: base.connection,
    lastActive: wantsLastActive(view.empty)
      ? await loadLastActive(spaceId, base, 'AD_CONVERSION', {}, () =>
          addDays(base.yesterday, -365)
        )
      : null,
  }
}

export async function loadSearchTerms(
  spaceId: string,
  params: SearchTermParams,
  now: Date
): Promise<SearchTermsPage> {
  const startedAt = Date.now()
  const base = await loadBase(spaceId, params, now)
  const [dailyLogKeys, cells] = await Promise.all([
    loadDailyLogKeys(spaceId, base),
    loadTermCells(spaceId, base, 'SHOPPINGKEYWORD_CONVERSION_DETAIL'),
  ])
  const { coverage, unsyncedCampaigns } = coverageFor(
    base,
    'SHOPPINGKEYWORD_CONVERSION_DETAIL',
    cells
  )

  // 아는 날만 조회한다. search-terms-core 는 날짜를 다시 거르지 않는다
  const known = base.targets.flatMap((customerId) => {
    const dates = coverage.knownDates(customerId)
    return dates.length ? [{ customerId, date: { in: dates.map(ymdToDate) } }] : []
  })
  const where = {
    spaceId,
    OR: known,
    campaignId: params.campaign ?? undefined,
    adgroupId:
      params.adgroup ?? (base.brandAdgroupIds ? { in: [...base.brandAdgroupIds] } : undefined),
    searchTerm: params.q ? { contains: params.q, mode: 'insensitive' as const } : undefined,
  }
  const by = ['customerId', 'searchTerm', 'campaignId', 'adgroupId'] as const

  const [perfRows, convRows] = known.length
    ? await Promise.all([
        prisma.naverAdSearchTermDaily.groupBy({ by: [...by], where, _sum: PERF_SUM }),
        prisma.naverAdConversionDaily.groupBy({
          by: [...by, 'convMethod', 'convType'],
          where: { ...where, reportType: 'SHOPPINGKEYWORD_CONVERSION_DETAIL' },
          _sum: CONV_SUM,
        }),
      ])
    : [[], []]

  const shopping = shoppingCampaignIds(base.entities)
  const built = buildSearchTerms({
    range: base.range,
    params,
    coverage,
    entities: base.entities,
    perf: perfRows.map(({ _sum, ...key }) => ({ ...key, ...perfValues(_sum) })),
    conv: convRows.map(({ _sum, ...key }) => ({ ...key, ...convValues(_sum) })),
    hasAccounts: base.accounts.length > 0,
    unsyncedCampaigns,
  })
  const view = {
    ...built,
    basis: { ...built.basis, starts: withNames(built.basis.starts, base.accountNames) },
  }
  // 검색어 전환 시작일 앞은 눌러도 「보관 시작 전」이라 찾지 않는다
  const lastActive = wantsLastActive(view.empty, params.q)
    ? await loadLastActive(
        spaceId,
        base,
        'SHOPPINGKEYWORD_CONVERSION_DETAIL',
        params,
        (customerId) => {
          const start = coverage.convStart(customerId)
          const yearAgo = addDays(base.yesterday, -365)
          return start && (start > yearAgo ? start : yearAgo)
        }
      )
    : null

  const page: SearchTermsPage = {
    view,
    lastActive,
    status: collectionStatus(base, dailyLogKeys),
    connection: base.connection,
    brands: brandOptions(base.entities),
    campaigns: base.entities
      .filter((e) => e.type === 'CAMPAIGN' && shopping.has(e.entityId))
      .map((e) => ({ id: e.entityId, name: e.name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ko')),
    adgroups: base.entities
      .filter((e) => e.type === 'ADGROUP')
      .map((e) => ({ id: e.entityId, name: e.name, campaignId: e.parentId }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ko')),
  }

  if (process.env.NODE_ENV !== 'production') {
    console.info('[naver-ads] loadSearchTerms', {
      ms: Date.now() - startedAt,
      perfRows: perfRows.length,
      convRows: convRows.length,
    })
  }
  return page
}
