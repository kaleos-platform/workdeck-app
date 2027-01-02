/** @jest-environment node */
import { prisma } from '@/lib/prisma'
import { addDays, REPORT_TYPES, ymdToDate } from '../plan'
import { overviewHref, parseSearchTermParams, parseViewParams } from '../view-params'
import { loadOverview, loadSearchTerms } from '../view-data'

jest.mock('server-only', () => ({}))

type Row = Record<string, unknown>
type DateCond = { in?: Date[]; gte?: Date; lte?: Date }
type Where = Row & {
  OR?: { customerId?: string; date: DateCond }[]
  date?: DateCond
}
type Args = { where: Where; by?: string[]; select?: Row; _sum?: Row; orderBy?: { date?: string } }
type Call = { model: string; method: string; args: Args }

// where 를 실제로 적용하는 가짜 prisma. 모르는 연산자는 던진다
jest.mock('@/lib/prisma', () => {
  const db: Record<string, Row[]> = {}
  const calls: Call[] = []
  const raw = (v: unknown) => (v instanceof Date ? v.getTime() : v)
  const matches = (row: Row, where: Row): boolean =>
    Object.entries(where).every(([key, cond]) => {
      if (cond === undefined) return true
      if (key === 'OR') return (cond as Row[]).some((w) => matches(row, w))
      const value = raw(row[key]) as never
      if (typeof cond !== 'object' || cond === null || cond instanceof Date)
        return value === raw(cond)
      return Object.entries(cond as Row).every(([op, x]) => {
        if (op === 'in') return (x as unknown[]).map(raw).includes(value)
        if (op === 'gte') return value >= (raw(x) as never)
        if (op === 'lte') return value <= (raw(x) as never)
        if (op === 'lt') return value < (raw(x) as never)
        if (op === 'contains') return String(value).toLowerCase().includes(String(x).toLowerCase())
        if (op === 'mode') return true
        throw new Error(`unknown operator ${op}`)
      })
    })
  const model = (name: string) => {
    const run = (method: string, args: Call['args']) => {
      calls.push({ model: name, method, args })
      return (db[name] ?? []).filter((r) => matches(r, args.where))
    }
    return {
      findMany: async (args: Args) => run('findMany', args),
      findFirst: async (args: Args) => {
        const dir = args.orderBy?.date === 'asc' ? 1 : -1
        return (
          run('findFirst', args).sort(
            (a, b) => dir * ((raw(a.date) as number) - (raw(b.date) as number))
          )[0] ?? null
        )
      },
      count: async (args: Args) => run('count', args).length,
      groupBy: async (args: Args & { by: string[] }) => {
        const groups = new Map<string, Row & { _sum: Record<string, number | null> }>()
        for (const row of run('groupBy', args)) {
          const key = JSON.stringify(args.by.map((k) => raw(row[k])))
          let g = groups.get(key)
          if (!g) {
            g = { ...Object.fromEntries(args.by.map((k) => [k, row[k]])), _sum: {} }
            for (const f of Object.keys(args._sum ?? {})) g._sum[f] = null
            groups.set(key, g)
          }
          for (const f of Object.keys(args._sum ?? {}))
            if (row[f] !== null) g._sum[f] = (g._sum[f] ?? 0) + (row[f] as number)
        }
        return [...groups.values()]
      },
    }
  }
  return {
    prisma: {
      __db: db,
      __calls: calls,
      naverAdAccountState: model('state'),
      naverAdEntity: model('entity'),
      naverAdCollectionLog: model('log'),
      naverAdSearchTermDaily: model('perf'),
      naverAdConversionDaily: model('conv'),
      spaceCredential: {
        findUnique: async (args: { where: { spaceId_provider: Row } }) => {
          calls.push({ model: 'credential', method: 'findUnique', args: args as never })
          return (db.credential ?? []).find((r) => matches(r, args.where.spaceId_provider)) ?? null
        },
      },
    },
  }
})

const { __db: db, __calls: calls } = prisma as unknown as {
  __db: Record<string, Row[]>
  __calls: Call[]
}

const SKD = 'SHOPPINGKEYWORD_DETAIL'
const SKCD = 'SHOPPINGKEYWORD_CONVERSION_DETAIL'
const ADC = 'AD_CONVERSION'
const NOW = new Date('2027-01-02T03:00:00Z') // 어제 = 2027-01-01
const PERIOD = parseViewParams({ days: '7' }, NOW) // 12-26 ~ 01-01
const DAYS = Array.from({ length: 7 }, (_, i) => addDays('2026-12-26', i))
const terms = (q: Record<string, string> = {}) => parseSearchTermParams({ days: '7', ...q }, NOW)

const add = (table: string, row: Row) => (db[table] ??= []).push(row)
const account = (customerId: string, done = '2027-01-01', spaceId = 's1') =>
  add('state', {
    spaceId,
    customerId,
    backfillStartedAt: new Date(`${done}T03:00:00Z`),
    backfillDoneAt: new Date(`${done}T03:00:00Z`),
  })
const entity = (entityId: string, extra: Row = {}) =>
  add('entity', {
    spaceId: 's1',
    customerId: 'A',
    type: 'CAMPAIGN',
    entityId,
    parentId: null,
    name: entityId,
    brandKey: null,
    channelKey: null,
    campaignType: 'SHOPPING',
    ...extra,
  })
const adgroup = (entityId: string, extra: Row = {}) =>
  entity(entityId, { type: 'ADGROUP', campaignType: null, parentId: 'cmp-1', ...extra })
const logs = (customerId: string, date: string, types = REPORT_TYPES, status = 'OK', s = 's1') => {
  for (const reportType of types)
    add('log', { spaceId: s, customerId, date: ymdToDate(date), reportType, status })
}
const perf = (date: string, extra: Row = {}) =>
  add('perf', {
    spaceId: 's1',
    customerId: 'A',
    date: ymdToDate(date),
    campaignId: 'cmp-1',
    adgroupId: 'grp-1',
    searchTerm: '원피스',
    impressions: 100,
    clicks: 10,
    cost: 10000,
    ...extra,
  })
const conv = (date: string, reportType: string, extra: Row = {}) =>
  add('conv', {
    spaceId: 's1',
    customerId: 'A',
    date: ymdToDate(date),
    reportType,
    campaignId: 'cmp-1',
    adgroupId: 'grp-1',
    searchTerm: reportType === ADC ? '' : '원피스',
    convMethod: 1,
    convType: 'purchase',
    convCount: 1,
    convAmount: 30000,
    ...extra,
  })

/** 계정 A, SHOPPING 캠페인 1개, 7일 모두 수집됨 */
function seed() {
  account('A')
  entity('cmp-1')
  adgroup('grp-1', { brandKey: 'ameaning' })
  for (const d of DAYS) logs('A', d)
}

const groupBys = (model: 'perf' | 'conv') =>
  calls.filter((c) => c.model === model && c.method === 'groupBy')
/** 본 조회만(미동기화 확인용 조회 제외) */
const main = (model: 'perf' | 'conv') =>
  groupBys(model).filter((c) =>
    c.args.by!.some((k: string) => k === 'searchTerm' || k === 'adgroupId')
  )
const dateIn = (call: Call, customerId: string): string[] =>
  call.args.where
    .OR!.find((o: Row) => o.customerId === customerId)
    ?.date.in!.map((d: Date) => d.toISOString().slice(0, 10)) ?? []

beforeEach(() => {
  for (const key of Object.keys(db)) delete db[key]
  calls.length = 0
  jest.spyOn(console, 'info').mockImplementation(() => {})
})

describe('조회 조건', () => {
  it('모든 조회에 spaceId, 전환 조회는 화면별 reportType 하나, 엔티티는 raw 제외', async () => {
    seed()
    await loadOverview('s1', PERIOD, NOW)
    expect(groupBys('conv').map((c) => c.args.where.reportType)).toEqual([ADC])
    await loadSearchTerms('s1', terms(), NOW)
    expect(
      groupBys('conv')
        .slice(1)
        .map((c) => c.args.where.reportType)
    ).toEqual([SKCD, SKCD])
    for (const c of calls.filter((c) => c.model !== 'credential'))
      expect(c.args.where.spaceId).toBe('s1')
    for (const c of calls.filter((c) => c.model === 'entity'))
      expect(Object.keys(c.args.select!)).not.toContain('raw')
  })

  it('기간은 Date 로, 일지는 보고서 3종 전부', async () => {
    seed()
    await loadOverview('s1', parseViewParams({ days: '30' }, NOW), NOW)
    expect(main('perf')[0].args.where.date!.gte).toEqual(ymdToDate('2026-12-03'))
    const period = calls.find((c) => c.model === 'log' && c.args.where.OR)!
    expect(period.args.where.reportType).toBeUndefined()
  })

  it('검색어 본 조회는 by 에 date 가 없다', async () => {
    seed()
    await loadSearchTerms('s1', terms(), NOW)
    for (const c of [...main('perf'), ...main('conv')]) expect(c.args.by).not.toContain('date')
    expect(main('perf')).toHaveLength(1)
    expect(main('conv')).toHaveLength(1)
  })

  it('campaign·adgroup·q·brand 필터가 두 조회에 같이 걸린다', async () => {
    seed()
    const params = terms({ campaign: 'cmp-1', adgroup: 'grp-1', q: '원피', brand: 'ameaning' })
    await loadSearchTerms('s1', params, NOW)
    for (const c of [main('perf')[0], main('conv')[0]])
      expect(c.args.where).toMatchObject({
        campaignId: 'cmp-1',
        adgroupId: 'grp-1',
        searchTerm: { contains: '원피', mode: 'insensitive' },
      })
  })

  it('brand 만 지정하면 그 브랜드 광고그룹으로 거른다', async () => {
    seed()
    await loadSearchTerms('s1', terms({ brand: 'ameaning' }), NOW)
    expect(main('perf')[0].args.where.adgroupId).toEqual({ in: ['grp-1'] })
    expect(main('conv')[0].args.where.adgroupId).toEqual({ in: ['grp-1'] })
  })

  it('brand 밖의 adgroup 은 조회 없이 NO_MATCH', async () => {
    seed()
    adgroup('grp-2', { brandKey: 'other' })
    const { view } = await loadSearchTerms(
      's1',
      terms({ brand: 'ameaning', adgroup: 'grp-2' }),
      NOW
    )
    expect(main('perf')).toHaveLength(0)
    expect(view.empty).toBe('NO_MATCH')
  })
})

describe('아는 날', () => {
  it('보관 시작 전 날은 광고비도 조회하지 않는다', async () => {
    seed()
    await loadSearchTerms('s1', terms({ days: '90' }), NOW)
    for (const c of [main('perf')[0], main('conv')[0]]) {
      expect(dateIn(c, 'A')).toContain('2026-11-17')
      expect(dateIn(c, 'A').filter((d) => d < '2026-11-17')).toEqual([])
    }
  })

  it('연결일이 다른 두 계정은 아는 날이 따로다', async () => {
    account('A', '2026-12-01')
    account('B', '2027-01-01')
    entity('cmp-1')
    entity('cmp-b', { customerId: 'B' })
    logs('A', '2026-11-10', [SKD, SKCD])
    logs('B', '2026-11-10', [SKD])
    perf('2026-11-10')
    perf('2026-11-10', { customerId: 'B', campaignId: 'cmp-b', cost: 777 })
    const { view } = await loadSearchTerms('s1', terms({ days: '90' }), NOW)
    for (const c of [main('perf')[0], main('conv')[0]]) {
      expect(dateIn(c, 'A')).toContain('2026-11-10')
      expect(dateIn(c, 'B')).not.toContain('2026-11-10')
    }
    expect(view.rows.map((r) => r.cost)).toEqual([10000])
  })

  it('전환 일지가 실패한 날은 조회에서 빠진다', async () => {
    seed()
    db.log.find(
      (l) => l.reportType === SKCD && (l.date as Date).getTime() === +ymdToDate('2026-12-28')
    )!.status = 'FAILED'
    await loadSearchTerms('s1', terms(), NOW)
    expect(dateIn(main('perf')[0], 'A')).toEqual(DAYS.filter((d) => d !== '2026-12-28'))
    expect(dateIn(main('conv')[0], 'A')).not.toContain('2026-12-28')
  })

  it('미동기화 칸을 먼저 구해 date.in 에서 뺀다', async () => {
    seed()
    conv('2026-12-29', SKCD, { campaignId: 'cmp-new' })
    const { view } = await loadSearchTerms('s1', terms(), NOW)
    expect(dateIn(main('perf')[0], 'A')).not.toContain('2026-12-29')
    expect(view.unsyncedCampaigns).toBe(1)
  })

  it('아는 날이 없으면 본 조회를 하지 않는다', async () => {
    // 일부러 만든 상태: 백필 시각이 조회 시각보다 훨씬 뒤라 기간 전체가 BEFORE
    account('A', '2027-06-01')
    const { view } = await loadSearchTerms('s1', terms(), NOW)
    expect(main('perf')).toHaveLength(0)
    expect(main('conv')).toHaveLength(0)
    expect(view.empty).toBe('BEFORE_START')
  })

  it('계정이 없으면 집계 조회를 하지 않는다', async () => {
    for (const { view } of [
      await loadOverview('s1', PERIOD, NOW),
      await loadSearchTerms('s1', terms(), NOW),
    ])
      expect(view.empty).toBe('NO_ACCOUNT')
    expect([...groupBys('perf'), ...groupBys('conv')]).toHaveLength(0)
  })
})

describe('합계', () => {
  it('두 Space 가 섞이지 않는다', async () => {
    seed()
    perf('2026-12-30')
    account('B', '2027-01-01', 's2')
    entity('cmp-s2', { spaceId: 's2', customerId: 'B' })
    logs('B', '2026-12-30', REPORT_TYPES, 'OK', 's2')
    perf('2026-12-30', { spaceId: 's2', customerId: 'B', campaignId: 'cmp-s2', cost: 5 })
    const overview = await loadOverview('s1', PERIOD, NOW)
    expect(overview.view.totals?.cost).toBe(10000)
    const search = await loadSearchTerms('s1', terms({ campaign: 'cmp-s2' }), NOW)
    expect(search.view.rows).toEqual([])
    expect(search.view.empty).toBe('NO_MATCH')
    expect(search.campaigns.map((c) => c.id)).toEqual(['cmp-1'])
  })

  it('두 전환 보고서가 섞이지 않는다', async () => {
    seed()
    perf('2026-12-30')
    conv('2026-12-30', ADC)
    conv('2026-12-30', SKCD)
    expect((await loadOverview('s1', PERIOD, NOW)).view.totals?.purchaseAmount).toBe(30000)
    expect((await loadSearchTerms('s1', terms(), NOW)).view.rows[0].purchaseAmount).toBe(30000)
  })

  it('WEB_SITE 캠페인은 합계에서 빠지고 미동기화로도 세지 않는다', async () => {
    seed()
    entity('cmp-web', { campaignType: 'WEB_SITE' })
    perf('2026-12-30')
    conv('2026-12-30', ADC)
    conv('2026-12-30', ADC, { campaignId: 'cmp-web', convAmount: 50000 })
    const { view } = await loadOverview('s1', PERIOD, NOW)
    expect(view.totals).toMatchObject({ purchaseAmount: 30000, purchaseRoas: 300 })
    expect(view.unsyncedCampaigns).toBe(0)
  })

  it('미동기화 캠페인만 있는 기간은 NOT_COLLECTED', async () => {
    seed()
    for (const d of DAYS) {
      perf(d, { campaignId: 'cmp-new' })
      conv(d, ADC, { campaignId: 'cmp-new' })
      conv(d, SKCD, { campaignId: 'cmp-new' })
    }
    const overview = await loadOverview('s1', PERIOD, NOW)
    expect(overview.view).toMatchObject({
      empty: 'NOT_COLLECTED',
      totals: null,
      unsyncedCampaigns: 1,
    })
    const search = await loadSearchTerms('s1', terms(), NOW)
    expect(search.view).toMatchObject({ empty: 'NOT_COLLECTED', rows: [], unsyncedCampaigns: 1 })
  })

  it('_sum 의 null 은 0', async () => {
    seed()
    perf('2026-12-30', { cost: null })
    expect((await loadOverview('s1', PERIOD, NOW)).view.totals?.cost).toBe(0)
    expect((await loadSearchTerms('s1', terms(), NOW)).view.rows[0].cost).toBe(0)
  })

  it('필터 목록과 수집 상태를 함께 돌려준다', async () => {
    seed()
    const page = await loadSearchTerms('s1', terms(), NOW)
    expect(page.brands).toEqual([{ key: 'ameaning', label: 'ameaning' }])
    expect(page.adgroups).toEqual([{ id: 'grp-1', name: 'grp-1', campaignId: 'cmp-1' }])
    expect(page.status.lastCollectedDate).toBe('2027-01-01')
  })
})

describe('수집 상태 범위와 대상 계정', () => {
  it('7일 창 안팎의 일지 범위가 맞다', async () => {
    account('A', '2026-12-01')
    for (let d = '2026-12-01'; d <= '2027-01-01'; d = addDays(d, 1))
      if (d !== '2026-12-25' && d !== '2026-12-26') logs('A', d)
    db.log.find(
      (l) => l.reportType === SKD && (l.date as Date).getTime() === +ymdToDate('2026-12-10')
    )!.status = 'FAILED'
    const { status } = await loadOverview('s1', PERIOD, NOW)
    expect(status).toMatchObject({
      missingRecent: ['2026-12-26'],
      gaps: 1,
      retrying: 1,
      lost: 0,
      backfill: { done: 71, total: 72 },
    })
  })

  it('백필이 끝난 계정이 없으면 일지 키를 조회하지 않는다', async () => {
    add('state', { spaceId: 's1', customerId: 'A', backfillStartedAt: NOW, backfillDoneAt: null })
    await loadOverview('s1', PERIOD, NOW)
    const keyQueries = calls.filter(
      (c) => c.model === 'log' && c.method === 'findMany' && !c.args.select!.status
    )
    expect(keyQueries).toHaveLength(0)
  })

  it('brand 필터면 그 브랜드 계정만 판정한다', async () => {
    seed()
    account('B')
    entity('cmp-b', { customerId: 'B' })
    adgroup('grp-b', { customerId: 'B', brandKey: 'other', parentId: 'cmp-b' })
    for (const d of DAYS) logs('B', d, REPORT_TYPES, d === '2026-12-28' ? 'FAILED' : 'OK')
    const search = await loadSearchTerms('s1', terms({ brand: 'ameaning' }), NOW)
    expect(main('perf')[0].args.where.OR!.map((o: Row) => o.customerId)).toEqual(['A'])
    expect(search.view.basis.unknownDates).toEqual([])
    const overview = await loadOverview(
      's1',
      parseViewParams({ days: '7', brand: 'ameaning' }, NOW),
      NOW
    )
    expect(main('perf')[1].args.where.customerId).toEqual({ in: ['A'] })
    expect(overview.view.unknownDates).toEqual([])
  })

  it('없는 brand 는 조회 없이 NO_MATCH', async () => {
    seed()
    const { view } = await loadOverview('s1', parseViewParams({ brand: 'nope' }, NOW), NOW)
    expect(groupBys('perf')).toHaveLength(0)
    expect(view.empty).toBe('NO_MATCH')
  })
})

describe('연결 상태', () => {
  const credential = (extra: Row = {}) =>
    add('credential', {
      spaceId: 's1',
      provider: 'naver-searchad',
      healthError: null,
      lastVerifiedAt: new Date('2027-01-01T03:00:00Z'),
      lastError: '보고서 실패',
      config: { customers: { ameaning: 'A' } },
      ...extra,
    })

  it('Space 범위의 저장 필드만 읽고 비밀값은 고르지 않는다', async () => {
    seed()
    await loadOverview('s1', PERIOD, NOW)
    await loadSearchTerms('s1', terms(), NOW)
    const reads = calls.filter((c) => c.model === 'credential')
    expect(reads).toHaveLength(2)
    for (const c of reads)
      expect(c.args).toEqual({
        where: { spaceId_provider: { spaceId: 's1', provider: 'naver-searchad' } },
        select: { healthError: true, lastVerifiedAt: true, config: true },
      })
  })

  it('두 화면 모두 저장된 값으로 판정하고 필터에 좁아지지 않는다', async () => {
    seed()
    entity('cmp-old', { customerId: 'OLD' })
    credential()
    const ok = { state: 'OK', accounts: 1, shoppingCampaigns: 1, verifiedDate: '2027-01-01' }
    const brand = parseViewParams({ brand: 'nope' }, NOW)
    expect((await loadOverview('s1', brand, NOW)).connection).toEqual(ok)
    expect((await loadSearchTerms('s1', terms(), NOW)).connection).toEqual(ok)
  })

  it('안내 줄 계정은 연결할 때 입력한 브랜드 키, 없으면 name 없음', async () => {
    seed()
    account('B', '2026-12-30')
    credential()
    const overview = await loadOverview('s1', PERIOD, NOW)
    expect(overview.status.termConvStarts.map((s) => s.name)).toEqual(['ameaning', undefined])
    const search = await loadSearchTerms(
      's1',
      parseSearchTermParams({ from: '2026-11-01', to: '2026-11-30' }, NOW),
      NOW
    )
    expect(search.view.basis.starts.map((s) => s.name)).toEqual(['ameaning', undefined])
  })

  it('다른 Space 의 자격증명은 보지 않는다', async () => {
    seed()
    credential({ spaceId: 's2' })
    expect((await loadOverview('s1', PERIOD, NOW)).connection).toEqual({ state: 'NO_CREDENTIAL' })
  })

  it.each([null, {}, { customers: null }, { customers: 'A' }, { customers: ['A'] }])(
    'config.customers 모양이 다르면 계정 0개: %p',
    async (config) => {
      seed()
      credential({ config })
      expect((await loadOverview('s1', PERIOD, NOW)).connection).toMatchObject({
        accounts: 0,
        shoppingCampaigns: 0,
      })
    }
  )
})

const day = (d: Date) => d.toISOString().slice(0, 10)
const perfLookups = () => calls.filter((c) => c.model === 'perf' && c.method === 'findFirst')
const DEFAULT = parseViewParams({}, NOW) // 12-03 ~ 01-01
const defaultTerms = (q: Record<string, string> = {}) => parseSearchTermParams(q, NOW)
const failConv = (date: string, reportType: string) =>
  logs('A', date, [reportType as 'AD_CONVERSION'], 'FAILED')

/** 계정 A, 일지 없음(백필이 건너뛴 날 = ZERO) */
function idle(done = '2027-01-02') {
  account('A', done)
  entity('cmp-1')
  adgroup('grp-1', { brandKey: 'ameaning' })
}
const period = (from: string, to: string) => ({ from, to, isDefault: false })

describe('상태 줄은 기간과 무관', () => {
  it('과거 기간도 최근 7일 일지를 따로 조회하고 status 가 같다', async () => {
    account('A', '2026-12-01')
    entity('cmp-1')
    for (let d = '2026-12-01'; d <= '2027-01-01'; d = addDays(d, 1))
      if (d !== '2026-12-10') logs('A', d)
    const past = parseViewParams({ from: '2026-11-01', to: '2026-11-30' }, NOW)
    for (const load of [loadOverview, loadSearchTerms]) {
      const base = (await load('s1', { ...defaultTerms(), period: DEFAULT.period }, NOW)).status
      calls.length = 0
      const status = (await load('s1', { ...defaultTerms(), period: past.period }, NOW)).status
      expect(status).toEqual(base)
      expect(status).toMatchObject({ missingRecent: [], gaps: 1, lost: 0 })
      const where = calls.find((c) => c.model === 'log' && c.args.where.OR)!.args.where
      expect(where.OR!.map((o) => [day(o.date.gte!), day(o.date.lte!)])).toEqual([
        ['2026-11-01', '2026-11-30'],
        ['2026-12-26', '2027-01-01'],
      ])
      const keys = calls.find(
        (c) => c.model === 'log' && c.method === 'findMany' && !c.args.select!.status
      )!
      expect(day(keys.args.where.date!.lte!)).toBe('2026-12-25')
    }
  })
})

describe('마지막 광고 기간', () => {
  const seedIdle = () => {
    idle()
    for (const d of ['2026-10-18', '2026-10-28', '2026-11-05', '2026-11-18', '2026-11-26']) perf(d)
  }

  it('의식주의 모양: 개요는 30일, 검색어 성과는 전환 시작일부터', async () => {
    seedIdle()
    const overview = await loadOverview('s1', DEFAULT, NOW)
    expect(['NO_SPEND', 'NO_ACTIVITY']).toContain(overview.view.empty)
    expect(overview.lastActive).toEqual(period('2026-10-28', '2026-11-26'))
    const search = await loadSearchTerms('s1', defaultTerms(), NOW)
    expect(['NO_SPEND', 'NO_ACTIVITY']).toContain(search.view.empty)
    expect(search.lastActive).toEqual(period('2026-11-18', '2026-11-26'))
  })

  it('BEFORE_START 에서도 찾는다', async () => {
    seedIdle()
    const page = await loadOverview(
      's1',
      parseViewParams({ from: '2025-01-01', to: '2025-01-31' }, NOW),
      NOW
    )
    expect(page.view.empty).toBe('BEFORE_START')
    expect(page.lastActive).toEqual(period('2026-10-28', '2026-11-26'))
  })

  it('광고 행이 없으면 null', async () => {
    idle()
    expect((await loadOverview('s1', DEFAULT, NOW)).lastActive).toBeNull()
    expect((await loadSearchTerms('s1', defaultTerms(), NOW)).lastActive).toBeNull()
  })

  it('계정이 둘이면 L 은 늦은 쪽, S 는 이른 쪽', async () => {
    idle()
    account('B', '2027-01-02')
    entity('cmp-b', { customerId: 'B' })
    perf('2026-11-10')
    perf('2026-11-26', { customerId: 'B', campaignId: 'cmp-b' })
    expect((await loadOverview('s1', DEFAULT, NOW)).lastActive).toEqual(
      period('2026-11-10', '2026-11-26')
    )
  })

  it('brand 필터는 그 브랜드 광고그룹 행만', async () => {
    idle()
    adgroup('grp-2', { brandKey: 'other' })
    perf('2026-11-20', { adgroupId: 'grp-2' })
    const brand = parseViewParams({ brand: 'ameaning' }, NOW)
    expect((await loadOverview('s1', brand, NOW)).lastActive).toBeNull()
    perf('2026-11-10')
    expect((await loadOverview('s1', brand, NOW)).lastActive).toEqual(
      period('2026-11-10', '2026-11-10')
    )
  })

  it('WEB_SITE 캠페인 행은 세지 않는다', async () => {
    idle()
    entity('cmp-web', { campaignType: 'WEB_SITE' })
    perf('2026-11-20', { campaignId: 'cmp-web' })
    expect((await loadOverview('s1', DEFAULT, NOW)).lastActive).toBeNull()
  })

  it('L 이 현재 기간 안이면 null', async () => {
    idle()
    failConv('2026-12-30', ADC)
    perf('2026-12-01') // 기간 밖이지만 L−29 안: 가드가 없으면 후보가 된다
    perf('2026-12-30')
    const page = await loadOverview('s1', DEFAULT, NOW)
    expect(page.view.empty).toBe('NO_SPEND')
    expect(page.lastActive).toBeNull()
  })

  it('q 가 있는 NO_MATCH 는 조회하지 않고, 필터만이면 조회한다', async () => {
    seedIdle()
    entity('cmp-2')
    adgroup('grp-2', { parentId: 'cmp-2' })
    perf('2026-11-30', { campaignId: 'cmp-2', adgroupId: 'grp-2' })
    const withQ = await loadSearchTerms('s1', defaultTerms({ campaign: 'cmp-1', q: '원' }), NOW)
    expect(withQ.view.empty).toBe('NO_MATCH')
    expect(withQ.lastActive).toBeNull()
    expect(perfLookups()).toHaveLength(0)
    const filtered = await loadSearchTerms('s1', defaultTerms({ campaign: 'cmp-1' }), NOW)
    expect(filtered.view.empty).toBe('NO_MATCH')
    expect(filtered.lastActive).toEqual(period('2026-11-18', '2026-11-26'))
    const byAdgroup = await loadSearchTerms('s1', defaultTerms({ adgroup: 'grp-1' }), NOW)
    expect(byAdgroup.lastActive).toEqual(period('2026-11-18', '2026-11-26'))
  })

  it('q 가 있으면 광고 없는 빈 화면도 조회하지 않는다(링크가 q 를 유지해 다시 빌 수 있다)', async () => {
    seedIdle()
    const old = { from: '2025-01-01', to: '2025-01-31' }
    expect((await loadSearchTerms('s1', defaultTerms(old), NOW)).lastActive).not.toBeNull()
    const before = perfLookups().length
    const page = await loadSearchTerms('s1', defaultTerms({ ...old, q: '원' }), NOW)
    expect(page.view.empty).toBe('BEFORE_START')
    expect(page.lastActive).toBeNull()
    expect(perfLookups()).toHaveLength(before)
  })

  it('NOT_COLLECTED·NO_ACCOUNT·데이터 있는 화면은 조회하지 않는다', async () => {
    const pages = async () => [
      await loadOverview('s1', DEFAULT, NOW),
      await loadSearchTerms('s1', defaultTerms(), NOW),
    ]
    const check = async (empty: string | null) => {
      for (const p of await pages()) {
        expect(p.view.empty).toBe(empty)
        expect(p.lastActive).toBeNull()
      }
    }
    await check('NO_ACCOUNT')
    add('state', { spaceId: 's1', customerId: 'A', backfillStartedAt: NOW, backfillDoneAt: null })
    await check('NOT_COLLECTED')
    db.state.length = 0
    seed()
    perf('2026-12-30')
    await check(null)
    expect(perfLookups()).toHaveLength(0)
  })

  it('후보 기간의 전환 일지가 전부 실패면 null, 전환 종류는 화면별', async () => {
    idle()
    perf('2026-11-26')
    logs('A', '2026-11-26', [SKD, ADC])
    failConv('2026-11-26', SKCD)
    expect((await loadSearchTerms('s1', defaultTerms(), NOW)).lastActive).toBeNull()
    expect((await loadOverview('s1', DEFAULT, NOW)).lastActive).toEqual(
      period('2026-11-26', '2026-11-26')
    )
    failConv('2026-11-26', ADC)
    expect((await loadOverview('s1', DEFAULT, NOW)).lastActive).toBeNull()
  })

  it('다른 브랜드 행만 표시 가능하면 null', async () => {
    idle()
    adgroup('grp-2', { brandKey: 'other' })
    for (const d of ['2026-11-18', '2026-11-26']) {
      perf(d)
      failConv(d, SKCD)
    }
    perf('2026-11-20', { adgroupId: 'grp-2' })
    const page = await loadSearchTerms('s1', defaultTerms({ brand: 'ameaning' }), NOW)
    expect(page.lastActive).toBeNull()
    expect(perfLookups().length).toBeGreaterThan(0)
  })

  it('후보 기간 칸이 미동기화뿐이면 null', async () => {
    idle()
    perf('2026-11-26')
    perf('2026-11-26', { campaignId: 'cmp-new' })
    expect((await loadOverview('s1', DEFAULT, NOW)).lastActive).toBeNull()
    expect((await loadSearchTerms('s1', defaultTerms(), NOW)).lastActive).toBeNull()
  })

  it('검색어 성과의 하한은 전환 시작일과 어제-365 중 늦은 날', async () => {
    idle('2025-01-02')
    for (let d = '2026-12-03'; d <= '2027-01-01'; d = addDays(d, 1)) logs('A', d)
    perf('2025-12-31')
    const page = await loadSearchTerms('s1', defaultTerms(), NOW)
    expect(page.view.empty).toBe('NO_SPEND')
    expect(page.lastActive).toBeNull()
    expect(day(perfLookups()[0].args.where.date!.gte!)).toBe('2026-01-01')
  })

  it('후보가 기본 기간과 같으면 isDefault', async () => {
    idle()
    for (const d of ['2026-12-03', '2027-01-01']) {
      logs('A', d)
      perf(d)
    }
    const nov = parseViewParams({ from: '2026-11-01', to: '2026-11-30' }, NOW)
    const page = await loadOverview('s1', nov, NOW)
    expect(page.view.empty).toBe('NO_SPEND')
    expect(page.lastActive).toEqual({ from: '2026-12-03', to: '2027-01-01', isDefault: true })
    expect(overviewHref({ period: page.lastActive! })).not.toMatch(/from|to=/)
  })
})
