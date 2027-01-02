import { buildCoverage, type LogRow } from '../coverage'
import type { EntityLite } from '../overview-core'
import { addDays } from '../plan'
import { buildSearchTerms, type TermConv, type TermPerf } from '../search-terms-core'
import type { SearchTermParams } from '../view-params'

type State = 'DATA' | 'OFF' | 'UNKNOWN' | 'ZERO' | 'BEFORE'
const CONV = 'SHOPPINGKEYWORD_CONVERSION_DETAIL'
// 2026-11-01 ~ 11-30. done = 12-26 → 검색어 전환(45일) 시작일 = 11-11
const DATES = Array.from({ length: 30 }, (_, i) => addDays('2026-11-01', i))
const RANGE = { from: DATES[0], to: DATES[29], dates: DATES }
const DONE = '2026-12-26T00:00:00Z'

/** states[계정][날짜] (없으면 DATA). BEFORE·ZERO 는 일지 없음 — 보관 시작일 앞뒤로 갈린다 */
function coverageOf(
  states: Record<string, Record<string, State>> = { A: {} },
  done: Record<string, string> = {}
) {
  const customerIds = Object.keys(states)
  const logs: LogRow[] = []
  for (const customerId of customerIds) {
    for (const date of DATES) {
      const state = states[customerId][date] ?? 'DATA'
      if (state === 'ZERO' || state === 'BEFORE') continue
      const perf = state === 'DATA' ? 'OK' : state === 'OFF' ? 'NONE' : 'FAILED'
      logs.push(
        { customerId, date, reportType: 'SHOPPINGKEYWORD_DETAIL', status: perf },
        { customerId, date, reportType: CONV, status: 'OK' }
      )
    }
  }
  return buildCoverage({
    logs,
    accounts: customerIds.map((customerId) => {
      const at = new Date(done[customerId] ?? DONE)
      return { customerId, backfillStartedAt: at, backfillDoneAt: at }
    }),
    customerIds,
    dates: DATES,
    conv: CONV,
  })
}

const all = (state: State, dates = DATES) => Object.fromEntries(dates.map((d) => [d, state]))

const entity = (
  type: EntityLite['type'],
  entityId: string,
  campaignType: string | null = null
): EntityLite => ({
  customerId: 'A',
  type,
  entityId,
  campaignType,
  parentId: null,
  name: `${entityId} 이름`,
  brandKey: null,
  channelKey: null,
})
const ENTITIES = [
  entity('CAMPAIGN', 'c1', 'SHOPPING'),
  entity('CAMPAIGN', 'web', 'WEB_SITE'),
  entity('ADGROUP', 'g1'),
  entity('ADGROUP', 'g2'),
]

const key = (searchTerm: string, adgroupId = 'g1', customerId = 'A', campaignId = 'c1') => ({
  customerId,
  searchTerm,
  campaignId,
  adgroupId,
})
const perf = (searchTerm: string, cost: number, ...rest: string[]): TermPerf => ({
  ...key(searchTerm, ...rest),
  impressions: 100,
  clicks: 10,
  cost,
})
const conv = (searchTerm: string, convAmount: number, extra: Partial<TermConv> = {}): TermConv => ({
  ...key(searchTerm),
  convMethod: 1,
  convType: 'purchase',
  convCount: 1,
  convAmount,
  ...extra,
})

const PARAMS: SearchTermParams = {
  period: { from: '2026-11-01', to: '2026-11-30', isDefault: true },
  brand: null,
  campaign: null,
  adgroup: null,
  q: '',
  page: 1,
  sort: 'cost',
  dir: 'desc',
}

function build(
  over: Partial<Omit<Parameters<typeof buildSearchTerms>[0], 'params'>> & {
    params?: Partial<SearchTermParams>
  } = {}
) {
  return buildSearchTerms({
    range: RANGE,
    coverage: coverageOf(),
    entities: ENTITIES,
    perf: [],
    conv: [],
    hasAccounts: true,
    unsyncedCampaigns: 0,
    ...over,
    params: { ...PARAMS, ...over.params },
  })
}
const terms = (view: ReturnType<typeof build>) => view.rows.map((r) => r.searchTerm)

describe('buildSearchTerms 행', () => {
  it('같은 검색어는 한 행', () => {
    const view = build({ perf: [perf('원피스', 100), perf('원피스', 200, 'g2')] })
    expect(view.rows).toHaveLength(1)
    expect(view.rows[0]).toMatchObject({ adgroupCount: 2, adgroupName: null, cost: 300 })
  })

  it('광고그룹이 하나면 이름, 엔티티가 없으면 id', () => {
    const view = build({ perf: [perf('원피스', 200), perf('치마', 100, 'gx')] })
    expect(view.rows[0]).toMatchObject({ adgroupCount: 1, adgroupName: 'g1 이름' })
    expect(view.rows[1]).toMatchObject({ adgroupName: 'gx' })
  })

  it('전환만 있는 검색어(늦은 전환)', () => {
    const view = build({ conv: [conv('원피스', 9000)] })
    expect(view.rows[0]).toMatchObject({
      cost: 0,
      purchaseRoas: null,
      purchaseAmount: 9000,
      adgroupCount: 1,
    })
  })

  it('전환이 없으면 구매 0 · ROAS 0', () => {
    const view = build({ perf: [perf('원피스', 5000)] })
    expect(view.rows[0]).toMatchObject({ purchaseCount: 0, purchaseAmount: 0, purchaseRoas: 0 })
  })

  it('구매는 purchase 만, 직접·간접 분리', () => {
    const view = build({
      perf: [perf('원피스', 10000)],
      conv: [
        conv('원피스', 20000),
        conv('원피스', 10000, { convMethod: 2 }),
        conv('원피스', 5000, { convType: 'add_to_cart' }),
      ],
    })
    expect(view.rows[0]).toMatchObject({
      purchaseCount: 2,
      purchaseAmount: 30000,
      purchaseDirect: 20000,
      purchaseIndirect: 10000,
      allConvAmount: 35000,
      purchaseRoas: 300,
      allRoas: 350,
    })
  })

  it('쇼핑검색 캠페인만 센다', () => {
    const view = build({
      perf: [perf('원피스', 5000)],
      conv: [conv('원피스', 9000), conv('원피스', 20000, { campaignId: 'web' })],
    })
    expect(view.rows[0].purchaseAmount).toBe(9000)
  })

  it('수집 안 된 날은 그 검색어가 들어온 계정들의 합집합', () => {
    const view = build({
      coverage: coverageOf({
        A: { '2026-11-15': 'UNKNOWN' },
        B: { '2026-11-15': 'UNKNOWN', '2026-11-16': 'UNKNOWN' },
        C: {},
      }),
      perf: [perf('원피스', 200), perf('원피스', 100, 'g1', 'B'), perf('치마', 50, 'g1', 'C')],
    })
    expect(view.rows[0]).toMatchObject({ partial: true, unknownDays: 2 })
    expect(view.rows[1]).toMatchObject({ partial: false, unknownDays: 0 })
  })
})

describe('buildSearchTerms 정렬·페이지', () => {
  it('기본은 광고비 내림차순', () => {
    const view = build({ perf: [perf('a', 100), perf('b', 300), perf('c', 200)] })
    expect(view.rows.map((r) => r.cost)).toEqual([300, 200, 100])
  })

  it.each([
    ['desc', [200, 50, null]],
    ['asc', [50, 200, null]],
  ] as const)('null 은 항상 끝 (%s)', (dir, expected) => {
    const view = build({
      params: { sort: 'purchaseRoas', dir },
      perf: [perf('a', 1000), perf('c', 1000)],
      conv: [conv('a', 500), conv('b', 900), conv('c', 2000)],
    })
    expect(view.rows.map((r) => r.purchaseRoas)).toEqual(expected)
  })

  it('클릭률·전환율로 정렬하고 값을 행에 싣는다', () => {
    const view = build({
      params: { sort: 'ctr' },
      perf: [
        { ...perf('a', 100), clicks: 2 },
        { ...perf('b', 100), clicks: 5 },
      ],
      conv: [conv('b', 900)],
    })
    expect(view.rows.map((r) => [r.searchTerm, r.ctr, r.cvr])).toEqual([
      ['b', 5, 20],
      ['a', 2, 0],
    ])
  })

  it.each(['desc', 'asc'] as const)('같은 값이면 검색어 순 (%s)', (dir) => {
    const view = build({ params: { dir }, perf: [perf('나', 100), perf('가', 100)] })
    expect(terms(view)).toEqual(['가', '나'])
  })

  const many = Array.from({ length: 120 }, (_, i) => perf(`t${i}`, 1000 - i))
  it.each([3, 9])('120행 page %i → 마지막 3페이지 20행', (page) => {
    const view = build({ params: { page }, perf: many })
    expect(view).toMatchObject({ total: 120, page: 3, pageCount: 3 })
    expect(view.rows).toHaveLength(20)
    expect(view.rows[0].searchTerm).toBe('t100')
  })
})

describe('buildSearchTerms 기준 일수', () => {
  it('BEFORE·UNKNOWN 은 완전한 날에서 뺀다', () => {
    const view = build({
      coverage: coverageOf({
        A: {
          ...all('BEFORE', DATES.slice(0, 10)),
          '2026-11-15': 'UNKNOWN',
          '2026-11-16': 'UNKNOWN',
        },
      }),
    })
    expect(view.basis).toEqual({
      completeDays: 18,
      totalDays: 30,
      beforeDates: DATES.slice(0, 10),
      unknownDates: ['2026-11-15', '2026-11-16'],
      zeroDays: 0,
      starts: [{ customerId: 'A', start: '2026-11-11' }],
    })
    expect(view.range).toEqual({ from: '2026-11-01', to: '2026-11-30', days: 30 })
  })

  it('한 계정만 비어도 그 날은 완전하지 않다', () => {
    const view = build({ coverage: coverageOf({ A: {}, B: { '2026-11-16': 'UNKNOWN' } }) })
    expect(view.basis).toMatchObject({ completeDays: 29, unknownDates: ['2026-11-16'] })
  })

  it('계정별 시작일은 BEFORE 가 있는 계정만, id 오름차순', () => {
    const view = build({
      coverage: coverageOf(
        {
          B: all('BEFORE', DATES.slice(0, 12)),
          A: all('BEFORE', DATES.slice(0, 10)),
          C: {},
        },
        { B: '2026-12-28T00:00:00Z' }
      ),
    })
    expect(view.basis.starts).toEqual([
      { customerId: 'A', start: '2026-11-11' },
      { customerId: 'B', start: '2026-11-13' },
    ])
  })

  it('ZERO 날은 완전한 날에 포함', () => {
    const view = build({ coverage: coverageOf({ A: all('ZERO', DATES.slice(11, 15)) }) })
    expect(view.basis).toMatchObject({ zeroDays: 4, completeDays: 30 })
  })
})

describe('buildSearchTerms 빈 상태', () => {
  it('미동기화 캠페인: 일부', () => {
    const view = build({
      coverage: coverageOf({ A: { '2026-11-15': 'UNKNOWN' } }),
      perf: [perf('원피스', 100)],
      unsyncedCampaigns: 1,
    })
    expect(view.rows).toHaveLength(1)
    expect(view.basis.unknownDates).toHaveLength(1)
    expect(view).toMatchObject({ unsyncedCampaigns: 1, empty: null })
  })

  it('미동기화 캠페인: 전부', () => {
    const view = build({ coverage: coverageOf({ A: all('UNKNOWN') }), unsyncedCampaigns: 1 })
    expect(view).toMatchObject({ unsyncedCampaigns: 1, empty: 'NOT_COLLECTED' })
  })

  it('계정 없음', () => {
    const view = build({ coverage: coverageOf({}), hasAccounts: false })
    expect(view.empty).toBe('NO_ACCOUNT')
  })

  it.each(['brand', 'campaign', 'adgroup'] as const)('%s 필터의 대상 계정이 없음', (name) => {
    const view = build({ coverage: coverageOf({}), params: { [name]: 'none' } })
    expect(view.empty).toBe('NO_MATCH')
    expect(view.basis.completeDays).toBe(0)
  })

  it.each([
    ['모든 칸 BEFORE', 'BEFORE', {}, 'BEFORE_START'],
    ['아는 칸이 전부 OFF', 'OFF', {}, 'NO_ACTIVITY'],
    ['OFF + 검색', 'OFF', { q: '원' }, 'NO_ACTIVITY'],
    ['DATA + 행 0', 'DATA', {}, 'NO_SPEND'],
    ['ZERO + 행 0', 'ZERO', {}, 'NO_SPEND'],
    ['행 0 + q', 'DATA', { q: '원' }, 'NO_MATCH'],
    ['행 0 + 필터', 'DATA', { adgroup: 'g1' }, 'NO_MATCH'],
  ] as const)('%s → %s', (_label, state, params, expected) => {
    // ZERO 는 보관 시작일(11-11) 뒤에서만 성립한다. 앞 10일은 OFF 로 채워 DATA 가 섞이지 않게 한다
    const cells =
      state === 'ZERO'
        ? { ...all('OFF', DATES.slice(0, 10)), ...all('ZERO', DATES.slice(10)) }
        : all(state)
    const view = build({
      coverage: coverageOf({ A: cells }, state === 'BEFORE' ? { A: '2027-03-01T00:00:00Z' } : {}),
      params,
    })
    expect(view.empty).toBe(expected)
  })

  describe('보관 시작 전', () => {
    // 전환 45일: done 2027-03-01 → 2027-01-15, done 2027-02-01 → 2026-12-18
    const done = { A: '2027-03-01T00:00:00Z', B: '2027-02-01T00:00:00Z' }
    const before = all('BEFORE')

    it('대상 칸 전부 BEFORE 면 dataStart 는 가장 이른 계정', () => {
      const view = build({ coverage: coverageOf({ A: before, B: before }, done) })
      expect(view).toMatchObject({ empty: 'BEFORE_START', dataStart: '2026-12-18' })
    })

    it('UNKNOWN 이 한 칸 섞이면 NOT_COLLECTED', () => {
      const mixed = { ...before, [DATES[0]]: 'UNKNOWN' as const }
      const view = build({ coverage: coverageOf({ A: before, B: mixed }, done) })
      expect(view).toMatchObject({ empty: 'NOT_COLLECTED', dataStart: null })
    })

    it('대상 계정이 없으면 BEFORE_START 가 아니다', () => {
      const view = build({ coverage: coverageOf({}) })
      expect(view).toMatchObject({ empty: 'NOT_COLLECTED', dataStart: null })
    })

    it('행이 있으면 칸 상태와 무관하게 null', () => {
      const view = build({
        coverage: coverageOf({ A: before }, done),
        perf: [perf('원피스', 1000)],
      })
      expect(view).toMatchObject({ empty: null, dataStart: null })
    })
  })

  it('아는 칸이 전부 OFF 여도 늦은 전환 행이 있으면 비어 있지 않다', () => {
    const view = build({
      coverage: coverageOf({ A: all('OFF') }),
      conv: [conv('원피스', 9000)],
    })
    expect(view.empty).toBeNull()
  })
})
