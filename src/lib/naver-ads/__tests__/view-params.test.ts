/** @jest-environment node */
import {
  dateRange,
  editPeriod,
  makePeriod,
  overviewHref,
  parseSearchTermParams,
  parseViewParams,
  quickPeriods,
  samePeriod,
  searchTermsHref,
  validYmd,
  yesterdayKst,
  type RawQuery,
} from '../view-params'

const NOW = new Date('2027-01-02T03:00:00Z')
const Y = '2027-01-01'
const DEFAULT = { from: '2026-12-03', to: Y, isDefault: true }
const custom = (from: string, to: string) => ({ from, to, isDefault: false })

describe('parseViewParams / parseSearchTermParams', () => {
  it('기본값', () => {
    expect(parseViewParams({}, NOW)).toEqual({ period: DEFAULT, brand: null })
    expect(parseSearchTermParams({}, NOW)).toEqual({
      period: DEFAULT,
      brand: null,
      campaign: null,
      adgroup: null,
      q: '',
      page: 1,
      sort: 'cost',
      dir: 'desc',
    })
  })

  const range = (from: string, to: string): RawQuery => ({ from, to })
  it.each<[string, RawQuery, ReturnType<typeof custom>]>([
    ['from·to', range('2026-11-01', '2026-11-30'), custom('2026-11-01', '2026-11-30')],
    ['from 만', { from: '2026-11-01' }, DEFAULT],
    ['to 만', { to: '2026-11-30' }, DEFAULT],
    ['없는 날', range('2026-02-30', '2026-03-10'), DEFAULT],
    ['13월', range('2026-13-01', '2026-12-10'), DEFAULT],
    ['0월', range('2026-00-10', '2026-12-10'), DEFAULT],
    ['연도 1000 미만', range('0202-01-01', '2026-12-10'), DEFAULT],
    ['from > to', range('2026-12-10', '2026-12-01'), DEFAULT],
    ['미래 to 는 어제로', range('2026-12-20', '2027-03-01'), custom('2026-12-20', Y)],
    ['시작일이 미래', range('2027-02-01', '2027-03-01'), DEFAULT],
    ['365일로 줄임', range('2025-01-01', '2026-12-31'), custom('2026-01-01', '2026-12-31')],
    ['days=7', { days: '7' }, custom('2026-12-26', Y)],
    ['days=90', { days: '90' }, custom('2026-10-04', Y)],
    ['days=30', { days: '30' }, DEFAULT],
    ['같은 날짜를 직접', range('2026-12-03', Y), DEFAULT],
    ['days=15', { days: '15' }, DEFAULT],
    [
      'from·to 우선',
      { days: '7', ...range('2026-11-01', '2026-11-30') },
      custom('2026-11-01', '2026-11-30'),
    ],
    ['틀린 from 이면 days', { days: '7', ...range('x', '2026-11-30') }, custom('2026-12-26', Y)],
    ['배열은 첫 값', { days: ['7', '90'] }, custom('2026-12-26', Y)],
  ])('%s', (_, sp, expected) => {
    expect(parseViewParams(sp, NOW).period).toEqual(expected)
  })

  it('id 형식이 아니면 null', () => {
    for (const key of ['brand', 'campaign', 'adgroup'] as const) {
      expect(parseSearchTermParams({ [key]: 'cmp-a001' }, NOW)[key]).toBe('cmp-a001')
      expect(parseSearchTermParams({ [key]: 'a b;--' }, NOW)[key]).toBeNull()
      expect(parseSearchTermParams({ [key]: 'a'.repeat(65) }, NOW)[key]).toBeNull()
    }
  })

  it('q 는 공백 제거 후 100자까지', () => {
    expect(parseSearchTermParams({ q: '  원피스  ' }, NOW).q).toBe('원피스')
    expect(parseSearchTermParams({ q: 'a'.repeat(101) }, NOW).q).toBe('a'.repeat(100))
  })

  it('page 는 1 이상 정수만', () => {
    for (const page of ['0', '-3', '2.5', 'x'])
      expect(parseSearchTermParams({ page }, NOW).page).toBe(1)
    expect(parseSearchTermParams({ page: '3' }, NOW).page).toBe(3)
  })

  it('sort', () => {
    expect(parseSearchTermParams({ sort: 'purchaseRoas:asc' }, NOW)).toMatchObject({
      sort: 'purchaseRoas',
      dir: 'asc',
    })
    expect(parseSearchTermParams({ sort: 'ctr:asc' }, NOW)).toMatchObject({
      sort: 'ctr',
      dir: 'asc',
    })
    expect(parseSearchTermParams({ sort: 'cvr' }, NOW)).toMatchObject({ sort: 'cvr', dir: 'desc' })
    expect(parseSearchTermParams({ sort: 'cost' }, NOW)).toMatchObject({
      sort: 'cost',
      dir: 'desc',
    })
    expect(parseSearchTermParams({ sort: 'hack' }, NOW)).toMatchObject({
      sort: 'cost',
      dir: 'desc',
    })
  })
})

describe('validYmd / yesterdayKst', () => {
  it('실제로 있는 날만', () => {
    expect(validYmd('2028-02-29')).toBe(true)
    for (const v of ['2027-02-29', '2026-13-01', '2026-1-1', '', '0999-01-01'])
      expect(validYmd(v)).toBe(false)
  })

  it('UTC 19시의 어제는 KST 기준', () => {
    expect(yesterdayKst(new Date('2027-01-01T19:30:00Z'))).toBe('2027-01-01')
  })
})

describe('quickPeriods', () => {
  const at = (iso: string) => {
    const list = quickPeriods(new Date(iso))
    return Object.fromEntries(list.map((q) => [q.key, q.period]))
  }

  it('라벨 순서와 기간', () => {
    const list = quickPeriods(NOW)
    expect(list.map((q) => q.label)).toEqual([
      '어제',
      '최근 7일',
      '최근 30일',
      '최근 90일',
      '이번 달',
      '지난 달',
    ])
    expect(list.map((q) => q.period)).toEqual([
      custom(Y, Y),
      custom('2026-12-26', Y),
      DEFAULT,
      custom('2026-10-04', Y),
      custom(Y, Y),
      custom('2026-12-01', '2026-12-31'),
    ])
  })

  it('1일에는 이번 달 비활성', () => {
    expect(at('2027-01-01T03:00:00Z')).toMatchObject({
      thisMonth: null,
      lastMonth: { from: '2026-12-01', to: '2026-12-31' },
    })
    // KST 로는 2월 1일
    expect(at('2027-01-31T19:30:00Z').thisMonth).toBeNull()
  })

  it('윤년 지난 달', () => {
    expect(at('2028-03-05T03:00:00Z').lastMonth).toMatchObject({
      from: '2028-02-01',
      to: '2028-02-29',
    })
  })

  it('samePeriod 는 from·to 만 본다', () => {
    expect(samePeriod(DEFAULT, custom(DEFAULT.from, Y))).toBe(true)
    expect(samePeriod(DEFAULT, custom(Y, Y))).toBe(false)
    expect(samePeriod(DEFAULT, null)).toBe(false)
  })
})

describe('dateRange', () => {
  it('월·연 경계를 오름차순으로', () => {
    expect(dateRange(makePeriod('2026-12-30', '2027-01-02', Y))).toEqual({
      from: '2026-12-30',
      to: '2027-01-02',
      dates: ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'],
    })
  })
})

describe('링크', () => {
  const period = makePeriod('2026-11-18', '2026-11-26', Y)

  it('기본값을 뺀다', () => {
    expect(overviewHref({ period: DEFAULT, brand: null })).toBe('/d/naver-ads')
    expect(searchTermsHref({ period: DEFAULT, adgroup: 'grp-1', q: '수분 크림', page: 1 })).toBe(
      '/d/naver-ads/search-terms?adgroup=grp-1&q=%EC%88%98%EB%B6%84+%ED%81%AC%EB%A6%BC'
    )
    expect(overviewHref({ period, brand: 'b' })).toBe(
      '/d/naver-ads?from=2026-11-18&to=2026-11-26&brand=b'
    )
  })

  it('sort 는 한 파라미터로, 순서는 고정, 다시 해석하면 같다', () => {
    expect(searchTermsHref({ sort: 'cost', dir: 'desc' })).toBe('/d/naver-ads/search-terms')
    expect(searchTermsHref({ sort: 'cost', dir: 'asc' })).toBe(
      '/d/naver-ads/search-terms?sort=cost%3Aasc'
    )
    const params = {
      period,
      brand: 'b',
      campaign: 'c',
      adgroup: 'g',
      q: 'a',
      sort: 'clicks' as const,
      dir: 'desc' as const,
      page: 2,
    }
    const href = searchTermsHref(params)
    expect(href).toBe(
      '/d/naver-ads/search-terms?from=2026-11-18&to=2026-11-26&brand=b&campaign=c&adgroup=g&q=a&sort=clicks&page=2'
    )
    const sp = Object.fromEntries(new URL(href, 'http://x').searchParams)
    expect(parseSearchTermParams(sp, NOW)).toEqual(params)
  })
})

describe('editPeriod', () => {
  const edit = (edge: 'from' | 'to', value: string, current = DEFAULT) =>
    editPeriod(current, edge, value, Y)

  it('바꾼 쪽은 어제까지, 순서가 뒤집히면 반대쪽을 맞춘다', () => {
    expect(edit('from', '2026-12-20')).toEqual(custom('2026-12-20', Y))
    expect(edit('from', '2027-01-05')).toEqual(custom(Y, Y))
    expect(edit('to', '2026-11-01')).toEqual(custom('2026-11-01', '2026-11-01'))
    expect(edit('to', '2027-03-01')).toEqual(DEFAULT)
  })

  it('365일을 넘으면 반대쪽을 당긴다', () => {
    expect(edit('from', '2025-06-01')).toEqual(custom('2025-06-01', '2026-05-31'))
    expect(edit('to', Y, custom('2026-01-01', '2026-06-30'))).toEqual(custom('2026-01-02', Y))
  })

  it.each(['', '0002-12-03', '2026-02-30'])('무효 값 %s 는 null', (value) => {
    expect(edit('from', value)).toBeNull()
    expect(edit('to', value)).toBeNull()
  })

  it('결과가 기본 30일이면 isDefault', () => {
    expect(edit('from', '2026-12-03', custom('2026-12-20', Y))).toEqual(DEFAULT)
  })
})
