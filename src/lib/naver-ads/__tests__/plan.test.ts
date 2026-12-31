/** @jest-environment node */
import {
  activityDays,
  addDays,
  backfillItems,
  callTimeoutMs,
  dueItems,
  evaluateHealth,
  interleave,
  kstToday,
  parseStatsDaily,
  parseStatsTotals,
  reconcileWarnings,
  REPORT_TYPES,
  withinRetention,
  type CampaignTotals,
  type CollectStatus,
  type LogState,
  type ReportType,
} from '../plan'

const NOW = new Date('2026-12-31T19:00:00Z')
const log = (
  date: string,
  reportType: ReportType,
  status: CollectStatus,
  fetchedAt: string | null = null,
  customerId = 'c1'
): LogState => ({
  customerId,
  date,
  reportType,
  status,
  fetchedAt: fetchedAt ? new Date(fetchedAt) : null,
})

it('UTC 19시 실행의 어제는 KST 기준이다', () => {
  expect(kstToday(NOW)).toBe('2027-01-01')
  expect(dueItems(NOW, ['c1'], [])[0]).toEqual({
    customerId: 'c1',
    date: '2026-12-31',
    reportType: 'SHOPPINGKEYWORD_DETAIL',
  })
})
it('일지가 없으면 최근 7일 × 3종 = 21건', () => expect(dueItems(NOW, ['c1'], [])).toHaveLength(21))
it('오늘 이미 받은 항목은 빠지고, 어제 받은 전환은 7일 치를 다시 받는다', () => {
  const days = Array.from({ length: 7 }, (_, i) => addDays('2026-12-31', -i))
  const today = days.flatMap((d) =>
    REPORT_TYPES.map((t) => log(d, t, 'OK', '2026-12-31T19:05:00Z'))
  )
  expect(dueItems(NOW, ['c1'], today)).toEqual([])
  const yesterday = days.flatMap((d) =>
    REPORT_TYPES.map((t) => log(d, t, 'OK', '2026-12-30T19:05:00Z'))
  )
  const due = dueItems(NOW, ['c1'], yesterday)
  expect(due.filter((i) => i.reportType === 'SHOPPINGKEYWORD_DETAIL').map((i) => i.date)).toEqual([
    '2026-12-31',
    '2026-12-30',
  ])
  expect(due.filter((i) => i.reportType === 'AD_CONVERSION')).toHaveLength(7)
  expect(due).toHaveLength(16)
})
it('창 안의 FAILED 는 오늘 시도했어도 다시 대상이고, NONE 은 OK 와 같이 취급한다', () => {
  const base = (s: CollectStatus) =>
    dueItems(
      NOW,
      ['c1'],
      [log('2026-12-27', 'SHOPPINGKEYWORD_DETAIL', s, '2026-12-31T19:05:00Z')]
    ).some((i) => i.date === '2026-12-27' && i.reportType === 'SHOPPINGKEYWORD_DETAIL')
  expect(base('FAILED')).toBe(true)
  expect(base('NONE')).toBe(false)
})
it('백필 PENDING 은 창 항목 뒤에, 검색어 전환부터 오래된 날 순으로 온다', () => {
  const due = dueItems(
    NOW,
    ['c1'],
    [
      log('2026-11-20', 'AD_CONVERSION', 'PENDING'),
      log('2026-11-25', 'SHOPPINGKEYWORD_CONVERSION_DETAIL', 'PENDING'),
      log('2026-11-20', 'SHOPPINGKEYWORD_CONVERSION_DETAIL', 'PENDING'),
    ]
  )
  expect(due.slice(21)).toEqual([
    { customerId: 'c1', date: '2026-11-20', reportType: 'SHOPPINGKEYWORD_CONVERSION_DETAIL' },
    { customerId: 'c1', date: '2026-11-25', reportType: 'SHOPPINGKEYWORD_CONVERSION_DETAIL' },
    { customerId: 'c1', date: '2026-11-20', reportType: 'AD_CONVERSION' },
  ])
})
it('보관 한도를 넘긴 PENDING 은 요청하지 않는다', () => {
  expect(
    dueItems(NOW, ['c1'], [log('2026-11-16', 'SHOPPINGKEYWORD_CONVERSION_DETAIL', 'PENDING')])
  ).toHaveLength(21) // 46일 전
  expect(withinRetention(NOW, '2026-11-17', 'SHOPPINGKEYWORD_CONVERSION_DETAIL')).toBe(true) // 45일 전
  expect(withinRetention(NOW, '2026-07-05', 'SHOPPINGKEYWORD_DETAIL')).toBe(true) // 180일 전
  expect(withinRetention(NOW, '2026-07-04', 'SHOPPINGKEYWORD_DETAIL')).toBe(false)
})
it('활동일: 비용이나 전환이 있는 날만, 클릭 0 이어도 전환이 있으면 포함', () => {
  expect(
    activityDays([
      { date: '2026-11-30', salesAmt: 0, ccnt: 1 },
      { date: '2026-11-29', salesAmt: 0, ccnt: 0 },
      { date: '2026-11-21', salesAmt: 5000, ccnt: 0 },
      { date: '2026-11-21', salesAmt: 100, ccnt: 0 },
    ])
  ).toEqual(['2026-11-21', '2026-11-30'])
})
it('백필 대상: 범위·보관 한도 밖은 뺀다', () => {
  const items = backfillItems(
    NOW,
    'c1',
    ['2026-06-01', '2026-11-10', '2026-11-21'],
    '2026-01-01',
    '2026-11-30'
  )
  expect(items.filter((i) => i.date === '2026-06-01').map((i) => i.reportType)).toEqual([
    'AD_CONVERSION',
  ])
  expect(items.filter((i) => i.date === '2026-11-10').map((i) => i.reportType)).toEqual([
    'SHOPPINGKEYWORD_DETAIL',
    'AD_CONVERSION',
  ])
  expect(items.filter((i) => i.date === '2026-11-21')).toHaveLength(3)
  expect(backfillItems(NOW, 'c1', ['2026-11-21'], '2026-11-22', '2026-11-30')).toEqual([])
})
it('대조: 클릭·구매는 정확히, 비용은 1%·10원까지 허용', () => {
  const s = (o: Partial<CampaignTotals>): CampaignTotals => ({
    campaignId: 'cmp-1',
    clicks: 10,
    cost: 12000,
    purchaseCount: 1,
    purchaseAmount: 51100,
    ...o,
  })
  expect(reconcileWarnings([s({})], [s({ cost: 11900 })], 'perf')).toEqual([])
  expect(reconcileWarnings([s({})], [s({ cost: 11000 })], 'perf')).toEqual([
    'cmp-1 비용 /stats 12000 ≠ 적재 11000',
  ])
  expect(reconcileWarnings([s({})], [s({ clicks: 9 })], 'perf')).toHaveLength(1)
  expect(
    reconcileWarnings([s({})], [s({ purchaseAmount: 0, purchaseCount: 0 })], 'purchase')
  ).toHaveLength(2)
  expect(reconcileWarnings([s({})], [], 'perf')).toHaveLength(2) // 적재가 없는데(NONE) /stats 에는 실적
  expect(reconcileWarnings([s({})], [s({ purchaseAmount: 0 })], 'perf')).toEqual([])
})
it('점검: 어제 일지가 없으면 MISSING, 이틀 연속 FAILED 면 FAILED_2D, 하루 실패는 알리지 않는다', () => {
  const ok = REPORT_TYPES.map((t) => log('2026-12-31', t, 'NONE', '2026-12-31T19:05:00Z'))
  expect(evaluateHealth(NOW, ['c1'], ok)).toEqual([])
  expect(evaluateHealth(NOW, ['c1'], ok.slice(1))).toEqual([
    { customerId: 'c1', reportType: 'SHOPPINGKEYWORD_DETAIL', kind: 'MISSING' },
  ])
  const f = (d: string) => log(d, 'AD_CONVERSION', 'FAILED', '2026-12-31T19:05:00Z')
  expect(evaluateHealth(NOW, ['c1'], [...ok.slice(0, 2), f('2026-12-31')])).toEqual([])
  expect(
    evaluateHealth(NOW, ['c1'], [...ok.slice(0, 2), f('2026-12-31'), f('2026-12-30')])
  ).toEqual([{ customerId: 'c1', reportType: 'AD_CONVERSION', kind: 'FAILED_2D' }])
})
it('/stats 응답 해석', () => {
  expect(
    parseStatsTotals({
      data: [{ id: 'cmp-1', clkCnt: 3, salesAmt: 3300, purchaseCcnt: 1, purchaseConvAmt: 51100 }],
    })
  ).toEqual([
    { campaignId: 'cmp-1', clicks: 3, cost: 3300, purchaseCount: 1, purchaseAmount: 51100 },
  ])
  expect(
    parseStatsDaily({
      summary: { dateStart: '2026-11-30', dateEnd: '2026-11-30' },
      data: [{ dateStart: '2026-11-30', dateEnd: '2026-11-30', clkCnt: 0, salesAmt: 0, ccnt: 1 }],
    })
  ).toEqual([{ date: '2026-11-30', salesAmt: 0, ccnt: 1 }])
  expect(() => parseStatsTotals({ nope: 1 })).toThrow()
})
it('창 밖 FAILED 는 하루 한 번 다시 대상이다', () => {
  const has = (fetchedAt: string) =>
    dueItems(NOW, ['c1'], [log('2026-11-25', 'AD_CONVERSION', 'FAILED', fetchedAt)]).some(
      (i) => i.date === '2026-11-25'
    )
  expect(has('2026-12-30T19:05:00Z')).toBe(true) // 어제 실패
  expect(has('2026-12-31T19:05:00Z')).toBe(false) // 오늘 이미 시도
})
it('점검: 보관 종료 7일 안의 미수집 항목은 EXPIRING', () => {
  const ok = REPORT_TYPES.map((t) => log('2026-12-31', t, 'NONE', '2026-12-31T19:05:00Z'))
  const T = 'SHOPPINGKEYWORD_CONVERSION_DETAIL' as const
  expect(
    evaluateHealth(
      NOW,
      ['c1'],
      [
        ...ok,
        log('2026-11-24', T, 'FAILED', '2026-12-31T19:05:00Z'),
        log('2026-11-23', T, 'PENDING'),
        log('2026-11-25', T, 'PENDING'),
      ]
    )
  ).toEqual([{ customerId: 'c1', reportType: T, kind: 'EXPIRING', count: 2 }]) // 11-25 는 8일 남음
})
it('호출 제한 시간은 남은 시간에 맞춰 줄어든다', () => {
  expect(callTimeoutMs(100_000, 0)).toBe(20_000)
  expect(callTimeoutMs(100_000, 85_000)).toBe(5_000)
  expect(callTimeoutMs(100_000, 95_000)).toBe(1_000)
})
it('interleave 는 대기열을 번갈아 꺼낸다', () => {
  expect(interleave([['a1', 'a2', 'a3'], ['b1'], []])).toEqual(['a1', 'b1', 'a2', 'a3'])
})

it('계정은 customerIds 순, 목록에 없는 계정의 일지는 무시한다', () => {
  const due = dueItems(
    NOW,
    ['c2', 'c1'],
    [log('2026-11-25', 'AD_CONVERSION', 'PENDING', null, 'gone')]
  )
  expect(due.slice(0, 2).map((i) => i.customerId)).toEqual(['c2', 'c1'])
  expect(due).toHaveLength(42)
})
