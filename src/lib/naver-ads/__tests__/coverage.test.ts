/** @jest-environment node */
import {
  buildCollectionStatus,
  buildConnectionStatus,
  buildCoverage,
  findUnsynced,
  type AccountRow,
  type LogRow,
} from '../coverage'
import {
  REPORT_TYPES,
  activityDays,
  addDays,
  backfillItems,
  type CollectStatus,
  type ReportType,
} from '../plan'

const P: ReportType = 'SHOPPINGKEYWORD_DETAIL'
const T: ReportType = 'SHOPPINGKEYWORD_CONVERSION_DETAIL'
const AD: ReportType = 'AD_CONVERSION'

const DONE = new Date('2026-12-31T20:00:00Z') // KST 2027-01-01
const acc = (customerId = 'A', at: Date | null = DONE, done: Date | null = at): AccountRow => ({
  customerId,
  backfillStartedAt: at,
  backfillDoneAt: done,
})
const log = (
  date: string,
  reportType: ReportType,
  status: CollectStatus,
  customerId = 'A'
): LogRow => ({
  customerId,
  date,
  reportType,
  status,
})
const cov = (logs: LogRow[], extra: Partial<Parameters<typeof buildCoverage>[0]> = {}) =>
  buildCoverage({
    logs,
    accounts: [acc()],
    customerIds: ['A'],
    dates: ['2026-12-20', '2026-12-21'],
    conv: T,
    ...extra,
  })

describe('buildCoverage 칸 상태', () => {
  const D = '2026-12-20'
  it.each<[string, LogRow[], string]>([
    ['OK+OK는 DATA', [log(D, P, 'OK'), log(D, T, 'OK')], 'DATA'],
    ['전환 NONE은 실제 0', [log(D, P, 'OK'), log(D, T, 'NONE')], 'DATA'],
    ['성과 NONE만 노출 없음', [log(D, P, 'NONE'), log(D, T, 'NONE')], 'OFF'],
    ['전환만 실패해도 통째로 뺀다', [log(D, P, 'OK'), log(D, T, 'FAILED')], 'UNKNOWN'],
    ['PENDING은 미수집', [log(D, P, 'PENDING')], 'UNKNOWN'],
    ['백필이 건너뛴 날은 ZERO', [], 'ZERO'],
  ])('%s', (_, logs, expected) => {
    expect(cov(logs).cell('A', D)).toBe(expected)
  })

  it('노출만 있고 비용·전환 0인 날은 ZERO', () => {
    const days = activityDays([
      { date: '2026-12-20', salesAmt: 0, ccnt: 0 },
      { date: '2026-12-21', salesAmt: 500, ccnt: 0 },
    ])
    const items = backfillItems(DONE, 'A', days, '2026-01-01', '2026-12-31')
    const c = cov(items.map((i) => ({ ...i, status: 'OK' as const })))
    expect(c.cell('A', '2026-12-20')).toBe('ZERO')
    expect(c.cell('A', '2026-12-21')).toBe('DATA')
  })

  it('백필 완료 전·startDay 이후·계정 상태 없음은 미수집', () => {
    expect(cov([], { accounts: [acc('A', DONE, null)] }).cell('A', D)).toBe('UNKNOWN')
    expect(cov([]).cell('A', '2027-01-02')).toBe('UNKNOWN')
    expect(cov([], { accounts: [] }).cell('A', D)).toBe('UNKNOWN')
  })

  it('다른 보고서만 일지가 있으면 미수집', () => {
    expect(cov([log(D, P, 'OK')], { conv: AD }).cell('A', D)).toBe('UNKNOWN')
    // P·C 밖의 보고서 일지도 센다
    expect(cov([log(D, AD, 'OK')]).cell('A', D)).toBe('UNKNOWN')
  })

  it('45일 경계', () => {
    expect(cov([]).cell('A', '2026-11-17')).toBe('ZERO')
    expect(cov([log('2026-11-16', P, 'OK')]).cell('A', '2026-11-16')).toBe('BEFORE')
    expect(cov([log('2026-11-10', AD, 'OK')]).cell('A', '2026-11-10')).toBe('BEFORE')
  })

  it('연결일이 다른 두 계정', () => {
    const c = cov(
      [log('2026-11-10', P, 'OK'), log('2026-11-10', T, 'OK'), log('2026-11-10', P, 'OK', 'B')],
      {
        accounts: [acc('A', new Date('2026-11-30T20:00:00Z')), acc('B')],
        customerIds: ['A', 'B'],
      }
    )
    expect(c.cell('A', '2026-11-10')).toBe('DATA')
    expect(c.cell('B', '2026-11-10')).toBe('BEFORE')
    expect(c.convStart('A')).toBe('2026-10-17')
    expect(c.convStart('B')).toBe('2026-11-17')
    expect(c.convStart('X')).toBeNull()
  })

  it('dataStart 는 성과·전환 보관 중 짧은 쪽, 백필 미완료는 null', () => {
    expect(cov([], { conv: AD }).dataStart('A')).toBe('2026-07-05')
    expect(cov([]).dataStart('A')).toBe('2026-11-17')
    expect(cov([]).dataStart('A')).toBe(cov([]).convStart('A'))
    expect(cov([], { accounts: [acc('A', DONE, null)] }).dataStart('A')).toBeNull()
    expect(cov([]).dataStart('X')).toBeNull()
  })

  it('명시 실패는 BEFORE보다 우선', () => {
    const logs = [log('2026-11-10', P, 'OK'), log('2026-11-10', T, 'FAILED')]
    expect(cov(logs).cell('A', '2026-11-10')).toBe('UNKNOWN')
    // 성과 FAILED + 전환은 일지 없음(BEFORE 추론)
    expect(cov([log('2026-11-10', P, 'FAILED')]).cell('A', '2026-11-10')).toBe('UNKNOWN')
  })

  it('스캔이 여러 날 걸리면 기준은 doneDay', () => {
    const c = cov([log('2026-11-16', P, 'OK')], {
      accounts: [acc('A', new Date('2026-12-29T20:00:00Z'), DONE)],
    })
    expect(c.cell('A', '2026-11-16')).toBe('BEFORE')
  })

  it('개요는 365일 기준', () => {
    const logs = [log('2026-11-10', P, 'OK'), log('2026-11-10', AD, 'OK')]
    expect(cov(logs, { conv: AD }).cell('A', '2026-11-10')).toBe('DATA')
  })

  it('미동기화 캠페인 행이 있는 칸은 UNKNOWN', () => {
    const c = cov([log('2026-12-21', P, 'OK'), log('2026-12-21', T, 'OK')], {
      unsyncedCells: [
        { customerId: 'A', date: '2026-12-20' },
        { customerId: 'A', date: '2026-12-21' },
      ],
    })
    expect(c.cell('A', '2026-12-20')).toBe('UNKNOWN')
    expect(c.cell('A', '2026-12-21')).toBe('UNKNOWN')
    expect(c.unknownDates()).toEqual(['2026-12-20', '2026-12-21'])
    expect(c.knownDates('A')).toEqual([])
  })
})

describe('buildCoverage 날짜 합치기', () => {
  const D = '2026-12-20'
  // 계정 하나를 원하는 칸 상태로 만드는 일지
  const make = (state: string, id: string): LogRow[] => {
    if (state === 'DATA') return [log(D, P, 'OK', id), log(D, T, 'OK', id)]
    if (state === 'OFF') return [log(D, P, 'NONE', id), log(D, T, 'NONE', id)]
    if (state === 'UNKNOWN') return [log(D, P, 'FAILED', id)]
    return []
  }
  it.each([
    ['DATA', 'UNKNOWN', 'UNKNOWN'],
    ['OFF', 'DATA', 'DATA'],
    ['ZERO', 'OFF', 'ZERO'],
    ['OFF', 'OFF', 'OFF'],
    ['DATA', 'BEFORE', 'BEFORE'],
  ])('A %s + B %s → %s', (a, b, expected) => {
    // BEFORE 는 B 의 연결일을 늦춰 만든다
    const accounts = [acc('A'), acc('B', b === 'BEFORE' ? new Date('2027-03-01T00:00:00Z') : DONE)]
    const c = cov([...make(a, 'A'), ...make(b, 'B')], {
      accounts,
      customerIds: ['A', 'B'],
      dates: [D],
    })
    expect(c.dayState(D)).toBe(expected)
    if (expected === 'BEFORE') {
      expect(c.beforeDates()).toEqual([D])
      expect(c.beforeDates('A')).toEqual([])
    }
  })

  it('known·unknown·complete·zero', () => {
    const dates = ['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23']
    const full = (date: string, id: string) => [log(date, P, 'OK', id), log(date, T, 'OK', id)]
    const c = cov(
      [
        ...full(dates[0], 'A'),
        log(dates[2], P, 'NONE'),
        log(dates[2], T, 'NONE'),
        log(dates[3], P, 'FAILED'),
        ...dates.flatMap((d) => full(d, 'B')),
      ],
      { accounts: [acc('A'), acc('B')], customerIds: ['A', 'B'], dates }
    )
    expect(c.knownDates('A')).toEqual(dates.slice(0, 3))
    expect(c.unknownDates()).toEqual([dates[3]])
    expect(c.unknownDates('B')).toEqual([])
    expect(c.completeDates()).toEqual(dates.slice(0, 3))
    expect(c.zeroDates()).toEqual([dates[1]])
  })
})

it('findUnsynced', () => {
  const row = (date: string, campaignId: string) => ({ customerId: 'A', date, campaignId })
  expect(
    findUnsynced(
      [
        row('2026-12-20', 'cmp-1'),
        row('2026-12-21', 'cmp-new'),
        row('2026-12-21', 'cmp-new'),
        row('2026-12-21', 'cmp-new2'),
      ],
      new Set(['cmp-1'])
    )
  ).toEqual({ cells: [{ customerId: 'A', date: '2026-12-21' }], campaigns: 2 })
})

describe('buildCollectionStatus', () => {
  const NOW = new Date('2027-01-02T03:00:00Z') // 어제 = 2027-01-01, 공백 구간 없음
  const ago = (n: number, now = NOW) => addDays(now.toISOString().slice(0, 10), -n)
  const status = (extra: Partial<Parameters<typeof buildCollectionStatus>[0]> = {}) =>
    buildCollectionStatus({
      now: NOW,
      accounts: [acc()],
      recentLogs: [],
      lastCollectedDate: null,
      oldDoneCount: 0,
      oldOpenLogs: [],
      dailyLogKeys: [],
      ...extra,
    })

  it('누락일', () => {
    const yesterday = '2027-01-01'
    const recentLogs = REPORT_TYPES.map((t) => log(yesterday, t, t === AD ? 'FAILED' : 'OK'))
    const s = status({ recentLogs, lastCollectedDate: yesterday })
    expect(s.missingRecent).toEqual([yesterday])
    expect(s.lastCollectedDate).toBe(yesterday)
  })

  it('백필 진행', () => {
    const oldOpenLogs = Array.from({ length: 60 }, (_, i) => log(ago(10 + (i % 30)), T, 'PENDING'))
    const s = status({ accounts: [acc('A', DONE, null)], oldDoneCount: 40, oldOpenLogs })
    expect(s).toMatchObject({ backfill: { done: 40, total: 100 }, retrying: 0, lost: 0 })
  })

  it('완료', () => {
    expect(status()).toMatchObject({ backfill: null, retrying: 0, lost: 0, gaps: 0 })
  })

  it('등록은 끝났는데 오래된 FAILED 1건', () => {
    const s = status({ oldDoneCount: 5, oldOpenLogs: [log(ago(20), P, 'FAILED')] })
    expect(s).toMatchObject({ backfill: { done: 5, total: 6 }, retrying: 1 })
  })

  it('보관 지난 실패는 영구 누락', () => {
    const s = status({ oldOpenLogs: [log(ago(50), T, 'FAILED'), log(ago(46), T, 'PENDING')] })
    expect(s).toMatchObject({ lost: 2, retrying: 0, backfill: null })
  })

  it('같은 날 여러 보고서 실패는 1일', () => {
    const s = status({ oldOpenLogs: [log(ago(20), P, 'FAILED'), log(ago(20), AD, 'FAILED')] })
    expect(s.retrying).toBe(1)
  })

  it('검색어 전환 시작일', () => {
    const s = status({ accounts: [acc('A'), acc('C', DONE, null)] })
    expect(s.termConvStarts).toEqual([{ customerId: 'A', start: '2026-11-17' }])
  })

  const range = (from: string, to: string) => {
    const out: string[] = []
    for (let d = from; d <= to; d = addDays(d, 1)) out.push(d)
    return out
  }
  const keys = (dates: string[]) =>
    dates.flatMap((date) =>
      REPORT_TYPES.map((reportType) => ({ customerId: 'A', date, reportType }))
    )
  const old = acc('A', new Date('2026-11-30T20:00:00Z')) // startDay 2026-12-01

  it('cron 이 10일 멈췄다 7일만 복구', () => {
    const s = status({
      now: new Date('2027-01-11T03:00:00Z'),
      accounts: [old],
      dailyLogKeys: keys(range('2026-12-01', '2026-12-31')),
    })
    expect(s).toMatchObject({ gaps: 3, lost: 0, backfill: null, retrying: 0 })
  })

  it('그 공백이 보관 한도를 넘김', () => {
    const s = status({
      now: new Date('2027-03-02T03:00:00Z'),
      accounts: [old],
      dailyLogKeys: keys([
        ...range('2026-12-01', '2026-12-31'),
        ...range('2027-01-04', '2027-02-22'),
      ]),
    })
    expect(s).toMatchObject({ lost: 3, gaps: 3 })
  })

  it('startDay 이전의 무일지는 공백이 아니다', () => {
    const s = status({
      now: new Date('2027-01-11T03:00:00Z'),
      dailyLogKeys: keys(range('2027-01-01', '2027-01-03')),
    })
    expect(s.gaps).toBe(0)
  })

  it('백필 미완료 계정은 공백을 세지 않는다', () => {
    const s = status({
      now: new Date('2027-01-11T03:00:00Z'),
      accounts: [acc('A', DONE, null)],
    })
    expect(s.gaps).toBe(0)
    expect(s.backfill).not.toBeNull()
  })
})

describe('buildConnectionStatus', () => {
  const credential = {
    healthError: null as string | null,
    lastVerifiedAt: new Date('2026-12-31T20:00:00Z') as Date | null, // KST 2027-01-01
    customerIds: ['A', 'B', 'A'], // 두 브랜드가 같은 계정
  }
  const campaigns = [
    { customerId: 'A', campaignType: 'SHOPPING' },
    { customerId: 'B', campaignType: 'SHOPPING' },
    { customerId: 'A', campaignType: 'WEB_SITE' },
    { customerId: 'OLD', campaignType: 'SHOPPING' }, // config 에서 빠진 계정
  ]
  const build = (over: Partial<typeof credential> = {}) =>
    buildConnectionStatus({ credential: { ...credential, ...over }, campaigns })

  it('자격증명이 없으면 NO_CREDENTIAL', () => {
    expect(buildConnectionStatus({ credential: null, campaigns })).toEqual({
      state: 'NO_CREDENTIAL',
    })
  })

  it('healthError 는 확인 시각이 있어도 FAILED', () => {
    expect(build({ healthError: 'x' })).toEqual({ state: 'FAILED' })
  })

  it('확인 시각도 오류도 없으면 CHECKING', () => {
    expect(build({ lastVerifiedAt: null })).toEqual({ state: 'CHECKING' })
  })

  it('OK: 중복 없는 계정 수, config 계정의 쇼핑 캠페인만, KST 날짜', () => {
    expect(build()).toEqual({
      state: 'OK',
      accounts: 2,
      shoppingCampaigns: 2,
      verifiedDate: '2027-01-01',
    })
  })
})
