import { buildCoverage, type LogRow } from '../coverage'
import {
  brandOptions,
  buildOverview,
  type ConvDay,
  type EntityLite,
  type PerfDay,
} from '../overview-core'
import { addConv, addPerf, emptyMetrics, ratios } from '../metrics'

type State = 'DATA' | 'OFF' | 'UNKNOWN' | 'ZERO'
const D1 = '2027-01-01'
const D2 = '2027-01-02'
const D3 = '2027-01-03'

/** states[계정][날짜] (없으면 DATA). ZERO 는 일지 없음 + 백필 시작 전 날짜 */
function coverageOf(
  dates: string[],
  states: Record<string, Record<string, State>> = { A: {} },
  done: Record<string, string> = {}
) {
  const customerIds = Object.keys(states)
  const logs: LogRow[] = []
  for (const customerId of customerIds) {
    for (const date of dates) {
      const state = states[customerId][date] ?? 'DATA'
      if (state === 'ZERO') continue
      const perf = state === 'DATA' ? 'OK' : state === 'OFF' ? 'NONE' : 'FAILED'
      logs.push(
        { customerId, date, reportType: 'SHOPPINGKEYWORD_DETAIL', status: perf },
        { customerId, date, reportType: 'AD_CONVERSION', status: 'OK' }
      )
    }
  }
  return buildCoverage({
    logs,
    accounts: customerIds.map((customerId) => {
      const at = new Date(done[customerId] ?? '2027-01-10T00:00:00Z')
      return { customerId, backfillStartedAt: at, backfillDoneAt: at }
    }),
    customerIds,
    dates,
    conv: 'AD_CONVERSION',
  })
}

const campaign = (entityId: string, customerId = 'A', campaignType = 'SHOPPING'): EntityLite => ({
  customerId,
  type: 'CAMPAIGN',
  entityId,
  campaignType,
  parentId: null,
  name: `캠페인 ${entityId}`,
  brandKey: null,
  channelKey: null,
})
const adgroup = (
  entityId: string,
  brandKey: string | null,
  customerId = 'A',
  channelKey: string | null = null
): EntityLite => ({
  customerId,
  type: 'ADGROUP',
  entityId,
  campaignType: null,
  parentId: 'cmp-1',
  name: `그룹 ${entityId}`,
  brandKey,
  channelKey,
})
const perf = (date: string, cost: number, over: Partial<PerfDay> = {}): PerfDay => ({
  customerId: 'A',
  date,
  campaignId: 'cmp-1',
  adgroupId: 'g1',
  impressions: 100,
  clicks: 10,
  cost,
  ...over,
})
const conv = (date: string, convAmount: number, over: Partial<ConvDay> = {}): ConvDay => ({
  customerId: 'A',
  date,
  campaignId: 'cmp-1',
  adgroupId: 'g1',
  convMethod: 1,
  convType: 'purchase',
  convCount: 1,
  convAmount,
  ...over,
})

function build(over: Partial<Parameters<typeof buildOverview>[0]> & { dates?: string[] } = {}) {
  const { dates = [D1], ...rest } = over
  return buildOverview({
    range: { from: dates[0], to: dates[dates.length - 1], dates },
    brand: null,
    coverage: coverageOf(dates),
    entities: [campaign('cmp-1'), adgroup('g1', 'ameaning')],
    perf: [],
    conv: [],
    hasAccounts: true,
    unsyncedCampaigns: 0,
    ...rest,
  })
}

describe('metrics', () => {
  it('구매는 purchase만', () => {
    const m = emptyMetrics()
    addPerf(m, { impressions: 100, clicks: 10, cost: 10000 })
    addConv(m, { convMethod: 1, convType: 'purchase', convCount: 1, convAmount: 30000 })
    addConv(m, { convMethod: 1, convType: 'add_to_cart', convCount: 1, convAmount: 50000 })
    expect(m).toMatchObject({ purchaseAmount: 30000, allConvAmount: 80000, purchaseCount: 1 })
    expect(ratios(m)).toEqual({ purchaseRoas: 300, allRoas: 800, cpc: 1000, ctr: 10, cvr: 10 })
  })

  it('직접·간접을 나눠 갖는다', () => {
    const m = emptyMetrics()
    for (const [convMethod, convAmount] of [
      [1, 20000],
      [2, 10000],
      [3, 5000],
    ]) {
      addConv(m, { convMethod, convType: 'purchase', convCount: 1, convAmount })
    }
    expect(m).toMatchObject({
      purchaseDirect: 20000,
      purchaseIndirect: 10000,
      purchaseAmount: 35000,
    })
  })

  it('분모 0은 null', () => {
    const m = emptyMetrics()
    addConv(m, { convMethod: 1, convType: 'purchase', convCount: 1, convAmount: 10000 })
    expect(ratios(m)).toEqual({
      purchaseRoas: null,
      allRoas: null,
      cpc: null,
      ctr: null,
      cvr: null,
    })
  })
})

describe('buildOverview', () => {
  it('수집된 날에 행이 없으면 0', () => {
    const view = build({ dates: [D1, D2, D3] })
    expect(view.range).toEqual({ from: D1, to: D3, days: 3 })
    expect(view.totals?.cost).toBe(0)
    expect(view.daily.map((d) => [d.state, d.cost, d.purchaseRoas])).toEqual(
      Array(3).fill(['DATA', 0, null])
    )
    expect(view.empty).toBe('NO_SPEND')
  })

  it('UNKNOWN 칸은 통째로 뺀다', () => {
    const view = build({
      dates: [D1, D2],
      coverage: coverageOf([D1, D2], { A: { [D2]: 'UNKNOWN' } }),
      perf: [perf(D1, 100), perf(D2, 900)],
      conv: [conv(D2, 5000)],
    })
    expect(view.totals).toMatchObject({ cost: 100, purchaseAmount: 0 })
    expect(view.daily[1]).toEqual({
      date: D2,
      state: 'UNKNOWN',
      cost: null,
      purchaseAmount: null,
      purchaseRoas: null,
    })
    expect(view.unknownDates).toEqual([D2])
  })

  it('OFF 날의 늦은 전환은 더한다', () => {
    const view = build({
      dates: [D3],
      coverage: coverageOf([D3], { A: { [D3]: 'OFF' } }),
      conv: [conv(D3, 12000)],
    })
    expect(view.totals?.purchaseAmount).toBe(12000)
    expect(view.daily[0]).toMatchObject({ state: 'OFF', cost: null, purchaseAmount: 12000 })
    expect(view.empty).toBeNull()
  })

  it('혼합 날은 partial, 보관 시작 전 날은 before 로 표시한다', () => {
    const OLD = '2025-01-01' // 일지 없음(ZERO) + 보관 한도 밖 → BEFORE
    const view = build({
      dates: [OLD, D1, D2],
      coverage: coverageOf([OLD, D1, D2], {
        A: { [OLD]: 'ZERO' },
        B: { [OLD]: 'ZERO', [D2]: 'UNKNOWN' },
      }),
    })
    expect(view.daily[0]).toMatchObject({ state: 'UNKNOWN', before: true })
    expect(view.daily[0].partial).toBeUndefined()
    expect(view.daily[1].partial).toBeUndefined()
    expect(view.daily[2]).toMatchObject({ state: 'UNKNOWN', partial: true })
    expect(view.daily[2].before).toBeUndefined()
  })

  it('ZERO 날은 0이고 빈칸이 아니다', () => {
    const date = '2026-12-20'
    const view = build({ dates: [date], coverage: coverageOf([date], { A: { [date]: 'ZERO' } }) })
    expect(view.daily[0]).toEqual({
      date,
      state: 'ZERO',
      cost: 0,
      purchaseAmount: 0,
      purchaseRoas: null,
    })
    expect(view.zeroDates).toEqual([date])
    expect(view.unknownDates).toEqual([])
    expect(view.totals?.cost).toBe(0)
  })

  it('계정이 둘일 때 행 단위 ⚠', () => {
    const view = build({
      dates: [D1, D2],
      coverage: coverageOf([D1, D2], { A: {}, B: { [D2]: 'UNKNOWN' } }),
      entities: [campaign('cmp-1'), campaign('cmp-b', 'B')],
      perf: [perf(D1, 200), perf(D1, 100, { customerId: 'B', campaignId: 'cmp-b' })],
    })
    const [a, b] = view.campaigns
    expect(a).toMatchObject({ partial: false, unknownDays: 0 })
    expect(a.adgroups[0]).toMatchObject({ partial: false, unknownDays: 0 })
    expect(b).toMatchObject({ partial: true, unknownDays: 1 })
    expect(b.adgroups[0]).toMatchObject({ partial: true, unknownDays: 1 })
    // 하루에 한 계정이라도 UNKNOWN 이면 추이는 빈칸, 아는 칸의 값은 합계에 남는다
    const mixed = build({
      coverage: coverageOf([D1], { A: {}, B: { [D1]: 'UNKNOWN' } }),
      perf: [perf(D1, 200)],
    })
    expect(mixed.daily[0]).toMatchObject({ state: 'UNKNOWN', cost: null })
    expect(mixed.totals?.cost).toBe(200)
  })

  const brandEntities = [
    campaign('cmp-1'),
    adgroup('g1', 'ameaning'),
    adgroup('g2', 'kreamd', 'A', '크림드 kreamd (https://smartstore.naver.com/kreamd)'),
  ]

  it('브랜드 필터', () => {
    const view = build({
      brand: 'ameaning',
      entities: brandEntities,
      perf: [perf(D1, 100), perf(D1, 900, { adgroupId: 'g2' })],
    })
    expect(view.totals?.cost).toBe(100)
    expect(view.campaigns[0].cost).toBe(100)
    expect(view.campaigns[0].adgroups.map((g) => g.id)).toEqual(['g1'])
    expect(view.brands.map((b) => b.key)).toEqual(['ameaning', 'kreamd'])
  })

  it('브랜드 라벨은 channelKey 표시 문자열, 없으면 brandKey', () => {
    expect(brandOptions([adgroup('g0', 'kreamd'), ...brandEntities])).toEqual([
      { key: 'ameaning', label: 'ameaning' },
      { key: 'kreamd', label: '크림드 kreamd' },
    ])
    const view = build({ entities: brandEntities, perf: [perf(D1, 1, { adgroupId: 'g2' })] })
    expect(view.campaigns[0].adgroups[0]).toMatchObject({
      brandKey: 'kreamd',
      brandLabel: '크림드 kreamd',
    })
  })

  it('없는 브랜드는 NO_MATCH', () => {
    const view = build({ brand: 'nope', coverage: coverageOf([D1], {}), perf: [perf(D1, 100)] })
    expect(view.empty).toBe('NO_MATCH')
    expect(view.totals).toBeNull()
  })

  it('엔티티에 없는 광고그룹', () => {
    const rows = [perf(D1, 100, { adgroupId: 'grp-x' })]
    expect(build({ perf: rows }).campaigns[0].adgroups[0]).toMatchObject({
      id: 'grp-x',
      name: 'grp-x',
      brandKey: null,
      brandLabel: null,
    })
    expect(build({ perf: rows, brand: 'ameaning' }).campaigns).toEqual([])
  })

  it('쇼핑검색 캠페인만 센다', () => {
    const view = build({
      entities: [campaign('cmp-1'), campaign('web', 'A', 'WEB_SITE')],
      perf: [perf(D1, 10000)],
      conv: [conv(D1, 30000), conv(D1, 50000, { campaignId: 'web' })],
    })
    expect(view.totals).toMatchObject({ purchaseAmount: 30000, purchaseRoas: 300 })
    expect(view.campaigns.map((c) => c.id)).toEqual(['cmp-1'])
    expect(view.daily[0].purchaseAmount).toBe(30000)
    expect(view.unsyncedCampaigns).toBe(0)
  })

  const unsyncedCoverage = (dates: string[], cells: string[]) =>
    buildCoverage({
      logs: dates.flatMap((date): LogRow[] => [
        { customerId: 'A', date, reportType: 'SHOPPINGKEYWORD_DETAIL', status: 'OK' },
        { customerId: 'A', date, reportType: 'AD_CONVERSION', status: 'OK' },
      ]),
      unsyncedCells: cells.map((date) => ({ customerId: 'A', date })),
      accounts: [],
      customerIds: ['A'],
      dates,
      conv: 'AD_CONVERSION',
    })

  it('미동기화 캠페인: 일부', () => {
    const view = build({
      dates: [D1, D2],
      coverage: unsyncedCoverage([D1, D2], [D2]),
      perf: [perf(D1, 100), perf(D2, 300), perf(D2, 5000, { campaignId: 'cmp-new' })],
      conv: [conv(D2, 9000, { campaignId: 'cmp-new' })],
      unsyncedCampaigns: 1,
    })
    expect(view.totals?.cost).toBe(100)
    expect(view.unknownDates).toEqual([D2])
    expect(view.unsyncedCampaigns).toBe(1)
    expect(view.empty).toBeNull()
  })

  it('미동기화 캠페인: 전부', () => {
    const view = build({
      coverage: unsyncedCoverage([D1], [D1]),
      perf: [perf(D1, 5000, { campaignId: 'cmp-new' })],
      unsyncedCampaigns: 1,
    })
    expect(view.totals).toBeNull()
    expect(view.empty).toBe('NOT_COLLECTED')
    expect(view.unsyncedCampaigns).toBe(1)
  })

  it('유형이 다른 캠페인은 칸 상태와 무관', () => {
    const view = build({
      entities: [campaign('web', 'A', 'WEB_SITE')],
      conv: [conv(D1, 50000, { campaignId: 'web' })],
    })
    expect(view.daily[0].state).toBe('DATA')
    expect(view.totals?.purchaseAmount).toBe(0)
    expect(view.unsyncedCampaigns).toBe(0)
  })

  it('정렬', () => {
    const ids = ['c1', 'c2', 'c3']
    const view = build({
      entities: ids.map((id) => campaign(id)),
      perf: [100, 300, 200].flatMap((cost, i) => [
        perf(D1, cost, { campaignId: ids[i] }),
        perf(D1, cost + 1, { campaignId: ids[i], adgroupId: 'g2' }),
      ]),
    })
    expect(view.campaigns.map((c) => c.id)).toEqual(['c2', 'c3', 'c1'])
    expect(view.campaigns[0].adgroups.map((g) => g.cost)).toEqual([301, 300])
  })

  it('빈 상태', () => {
    expect(build({ hasAccounts: false }).empty).toBe('NO_ACCOUNT')
    const cases = [
      ['UNKNOWN', 'NOT_COLLECTED', undefined],
      ['OFF', 'NO_ACTIVITY', undefined],
      ['ZERO', 'NO_SPEND', 0],
    ] as const
    for (const [state, empty, cost] of cases) {
      const view = build({ coverage: coverageOf([D1], { A: { [D1]: state } }) })
      expect(view.empty).toBe(empty)
      expect(view.totals?.cost).toBe(cost)
      if (cost === undefined) expect(view.totals).toBeNull()
    }
  })

  describe('보관 시작 전', () => {
    // 성과 180일: done 2027-01-10 → 2026-07-14, done 2027-01-05 → 2026-07-09
    const old = ['2026-01-01', '2026-01-02']
    const none = Object.fromEntries(old.map((d) => [d, 'ZERO' as const])) // 일지 없음
    const done = { B: '2027-01-05T00:00:00Z' }

    it('대상 칸 전부 BEFORE 면 BEFORE_START, dataStart 는 가장 이른 계정', () => {
      const view = build({
        dates: old,
        coverage: coverageOf(old, { A: none, B: none }, done),
      })
      expect(view).toMatchObject({ empty: 'BEFORE_START', dataStart: '2026-07-09' })
    })

    it('UNKNOWN 이 한 칸 섞이면 NOT_COLLECTED', () => {
      const view = build({
        dates: old,
        coverage: coverageOf(old, { A: none, B: { ...none, [old[0]]: 'UNKNOWN' } }, done),
      })
      expect(view).toMatchObject({ empty: 'NOT_COLLECTED', dataStart: null })
    })

    it('대상 계정이 없으면 BEFORE_START 가 아니다', () => {
      const view = build({ coverage: coverageOf([D1], {}) })
      expect(view).toMatchObject({ empty: 'NOT_COLLECTED', dataStart: null })
    })
  })

  it('합계 = 캠페인 행의 합', () => {
    const view = build({
      coverage: coverageOf([D1], { A: {}, B: {} }),
      entities: [campaign('c1'), campaign('c2'), campaign('c3', 'B')],
      perf: [
        perf(D1, 11, { campaignId: 'c1' }),
        perf(D1, 22, { campaignId: 'c2' }),
        perf(D1, 33, { customerId: 'B', campaignId: 'c3' }),
      ],
    })
    expect(view.campaigns).toHaveLength(3)
    expect(view.totals?.cost).toBe(view.campaigns.reduce((sum, c) => sum + c.cost, 0))
  })
})
