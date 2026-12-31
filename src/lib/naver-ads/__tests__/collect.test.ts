import { collectItem, runNaverAdsCollect } from '../collect'
import { enqueueNaverAdsBackfill } from '../backfill'
import { syncNaverAdEntities } from '../entities'
import { ymdToDate, type DueItem, type ReportType } from '../plan'
import { prisma } from '@/lib/prisma'
import {
  createStatReport,
  downloadStatReport,
  getStatReportJob,
  loadNaverCred,
  NaverApiError,
  naverRequest,
} from '@/lib/agent/integrations/naver-searchad'

jest.mock('@/lib/prisma', () => {
  const prisma = {
    $transaction: jest.fn(),
    naverAdSearchTermDaily: { deleteMany: jest.fn(), createMany: jest.fn(), groupBy: jest.fn() },
    naverAdConversionDaily: { deleteMany: jest.fn(), createMany: jest.fn(), groupBy: jest.fn() },
    naverAdCollectionLog: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      upsert: jest.fn(),
      createMany: jest.fn(),
    },
    naverAdEntity: { findMany: jest.fn() },
    naverAdAccountState: {
      findUnique: jest.fn(),
      upsert: jest.fn(),
      updateMany: jest.fn(),
      update: jest.fn(),
    },
    deckInstance: { findMany: jest.fn() },
  }
  return { prisma }
})
jest.mock('@/lib/agent/integrations/naver-searchad', () => {
  const actual = jest.requireActual('@/lib/agent/integrations/naver-searchad')
  return {
    NaverApiError: actual.NaverApiError,
    isNaverNoData: actual.isNaverNoData,
    isNaverTransient: actual.isNaverTransient,
    REPORT_PENDING: actual.REPORT_PENDING,
    createStatReport: jest.fn(),
    getStatReportJob: jest.fn(),
    downloadStatReport: jest.fn(),
    loadNaverCred: jest.fn(),
    naverRequest: jest.fn(),
  }
})
jest.mock('../entities', () => ({
  ...jest.requireActual('../entities'),
  syncNaverAdEntities: jest.fn(),
}))
jest.mock('../backfill', () => ({
  ...jest.requireActual('../backfill'),
  enqueueNaverAdsBackfill: jest.fn(),
}))

const createMock = createStatReport as jest.Mock
const getJobMock = getStatReportJob as jest.Mock
const downloadMock = downloadStatReport as jest.Mock
const loadCredMock = loadNaverCred as jest.Mock
const requestMock = naverRequest as jest.Mock
const syncMock = syncNaverAdEntities as jest.Mock
const backfillMock = enqueueNaverAdsBackfill as jest.Mock
const db = prisma as unknown as Record<string, Record<string, jest.Mock>>
const perf = db.naverAdSearchTermDaily
const conv = db.naverAdConversionDaily
const log = db.naverAdCollectionLog
const entity = db.naverAdEntity
const state = db.naverAdAccountState

const NOW = new Date('2026-11-16T19:00:00Z') // KST 2026-11-17 04:00
const CRED = {
  id: 'ncred',
  secret: { apiKey: 'k', secretKey: 's' },
  config: { managerCustomerId: '1', customers: { a: 'c1' } },
}
const BUILT = {
  reportJobId: 1,
  status: 'BUILT',
  downloadUrl: 'https://api.searchad.naver.com/report-download?authtoken=zzz',
}
const RUNNING = { reportJobId: 77, status: 'RUNNING' }

const perfRow = (term: string, cost: number, hour = '00') => [
  '20261115',
  'c1',
  'cmp-1',
  'grp-1',
  term,
  'nad-1',
  hour,
  '',
  '',
  '',
  'M',
  '10',
  '1',
  String(cost),
  '20',
  '',
]
const PERF_ROWS = [perfRow('가', 500), perfRow('가', 300, '01'), perfRow('나', 300)]
const item = (reportType: ReportType = 'SHOPPINGKEYWORD_DETAIL'): DueItem => ({
  customerId: 'c1',
  date: '2026-11-15',
  reportType,
})

// 가짜 타이머에서 promise 가 끝날 때까지 시간을 1초씩 넘긴다.
async function settle<T>(p: Promise<T>): Promise<T> {
  let done = false
  const tracked = p.finally(() => {
    done = true
  })
  for (let i = 0; !done && i < 1000; i++) await jest.advanceTimersByTimeAsync(1000)
  return tracked
}
const collect = (i = item(), ms = 200_000) =>
  settle(collectItem('sp1', CRED, i, { now: NOW, deadlineMs: Date.now() + ms }))
const run = (ms = 200_000) => settle(runNaverAdsCollect({ now: NOW, deadlineMs: Date.now() + ms }))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const logWrites = () => log.upsert.mock.calls.map((c) => c[0].update)
const lastLog = () => logWrites().at(-1)
// 첫 쓰기는 작업 번호 저장일 수 있어 상태가 있는 쓰기를 고른다.
const statusWrite = () => logWrites().find((w) => w.status)
const apiError = (status?: number, retryable = false, code?: number, message = '실패') =>
  new NaverApiError(message, { status, retryable, code })
const accounts = (...ids: string[]) =>
  loadCredMock.mockImplementation(async (_s: string, audit: string[]) => {
    audit.push('ncred')
    return {
      ...CRED,
      config: { ...CRED.config, customers: Object.fromEntries(ids.map((id) => [id, id])) },
    }
  })
const createdFor = () => createMock.mock.calls.map((c) => c[1])

beforeEach(() => {
  jest.resetAllMocks()
  jest.useFakeTimers()
  jest.setSystemTime(NOW)
  db.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(prisma))
  log.findUnique.mockResolvedValue(null)
  log.findMany.mockResolvedValue([])
  log.upsert.mockResolvedValue({})
  log.createMany.mockResolvedValue({ count: 0 })
  perf.groupBy.mockResolvedValue([])
  conv.groupBy.mockResolvedValue([])
  entity.findMany.mockResolvedValue([{ entityId: 'cmp-1' }])
  state.findUnique.mockResolvedValue({ backfillDoneAt: NOW })
  db.deckInstance.findMany.mockResolvedValue([{ spaceId: 'sp1' }])
  createMock.mockResolvedValue(BUILT)
  downloadMock.mockResolvedValue(PERF_ROWS)
  requestMock.mockResolvedValue({ data: [] })
  syncMock.mockResolvedValue({ complete: true })
  backfillMock.mockResolvedValue({ campaigns: 0, done: 0, finished: true, enqueued: 0 })
  accounts('c1')
})
afterEach(() => jest.useRealTimers())

describe('collectItem', () => {
  it('성과 보고서를 집계해 날짜 범위를 교체 적재한다', async () => {
    await expect(collect()).resolves.toBe('OK')
    expect(perf.deleteMany).toHaveBeenCalledTimes(1)
    expect(perf.deleteMany.mock.calls[0][0].where).toEqual({
      spaceId: 'sp1',
      customerId: 'c1',
      date: ymdToDate('2026-11-15'),
    })
    expect(perf.createMany.mock.calls[0][0].data).toHaveLength(2)
    expect(lastLog()).toMatchObject({ status: 'OK', rowCount: 3, reportJobId: null })
  })

  it('같은 보고서를 두 번 적재해도 결과가 같다(멱등)', async () => {
    await collect()
    await collect()
    expect(perf.createMany.mock.calls[0][0]).toEqual(perf.createMany.mock.calls[1][0])
    for (const i of [0, 1])
      expect(perf.deleteMany.mock.invocationCallOrder[i]).toBeLessThan(
        perf.createMany.mock.invocationCallOrder[i]
      )
  })

  it('전환 교체 범위에는 reportType 이 들어간다', async () => {
    downloadMock.mockResolvedValue([
      ['20261115', 'c1', 'cmp-1', 'grp-1', '', 'nad-1', '', '', 'M', '1', 'purchase', '1', '1000'],
    ])
    await collect(item('AD_CONVERSION'))
    expect(conv.deleteMany.mock.calls[0][0].where).toMatchObject({ reportType: 'AD_CONVERSION' })
    expect(conv.createMany.mock.calls[0][0].data[0]).toMatchObject({ reportType: 'AD_CONVERSION' })
    expect(perf.deleteMany).not.toHaveBeenCalled()
  })

  it('10004 는 NONE 으로 남기고 0 행을 만들지 않는다', async () => {
    createMock.mockRejectedValue(apiError(400, false, 10004))
    await expect(collect()).resolves.toBe('NONE')
    expect(perf.createMany).not.toHaveBeenCalled()
    expect(lastLog()).toMatchObject({ status: 'NONE', rowCount: 0 })
  })

  it('status NONE 보고서와 0행 BUILT 도 NONE 이다', async () => {
    createMock.mockResolvedValueOnce({ reportJobId: 1, status: 'NONE' })
    await expect(collect()).resolves.toBe('NONE')
    downloadMock.mockResolvedValue([])
    await expect(collect()).resolves.toBe('NONE')
    expect(perf.createMany).not.toHaveBeenCalled()
  })

  it.each([
    ['OK였던 날의 재수집이 NONE이면 행을 보존한다', 'OK'],
    ['OK→FAILED→NONE 순서에서도 행을 보존한다', 'FAILED'],
  ])('%s', async (_name, status) => {
    log.findUnique.mockResolvedValue({ status, rowCount: 5, reportJobId: null })
    createMock.mockResolvedValue({ reportJobId: 1, status: 'NONE' })
    await expect(collect()).resolves.toBe('OK')
    expect(perf.deleteMany).not.toHaveBeenCalled()
    expect(statusWrite()).toMatchObject({ status: 'OK' })
    expect(statusWrite()).not.toHaveProperty('rowCount')
    // 대조가 경고를 덧붙여도 보존 경고는 남는다
    expect(lastLog().warning).toContain('NONE')
    // 이전 실패 문구는 지운다
    expect(statusWrite()).toMatchObject({ error: null })
  })

  it('데이터가 없던 날의 NONE 은 NONE 으로 남긴다', async () => {
    log.findUnique.mockResolvedValue({ status: 'FAILED', rowCount: 0, reportJobId: null })
    createMock.mockResolvedValue({ reportJobId: 1, status: 'NONE' })
    await collect()
    expect(statusWrite()).toMatchObject({ status: 'NONE' })
  })

  it('형식 오류는 FAILED이고 기존 행을 건드리지 않는다', async () => {
    downloadMock.mockResolvedValue([PERF_ROWS[0].slice(0, 15)])
    await expect(collect()).resolves.toBe('FAILED')
    expect(perf.deleteMany).not.toHaveBeenCalled()
    expect(perf.createMany).not.toHaveBeenCalled()
    expect(lastLog()).toMatchObject({ status: 'FAILED', reportJobId: null })
    expect(lastLog().error).toBeDefined()
    expect(lastLog()).not.toHaveProperty('lastOkAt')
    expect(lastLog()).not.toHaveProperty('rowCount')
  })

  it('오류 문구의 비밀값은 일지에 남지 않는다', async () => {
    createMock.mockRejectedValue(new Error(`authtoken=abc123secret ${'x'.repeat(600)}`))
    await collect()
    expect(lastLog().error).not.toContain('abc123secret')
    expect(lastLog().error.length).toBeLessThanOrEqual(500)
  })

  it('60초 안에 안 만들어진 보고서는 다음 실행이 같은 작업을 이어받는다', async () => {
    createMock.mockResolvedValue(RUNNING)
    getJobMock.mockResolvedValue(RUNNING)
    await expect(collect()).resolves.toBe('BUILDING')
    expect(lastLog()).toMatchObject({ status: 'PENDING', reportJobId: '77' })
    expect(perf.deleteMany).not.toHaveBeenCalled()
    expect(JSON.stringify(log.upsert.mock.calls)).not.toContain('downloadUrl')

    createMock.mockClear()
    log.findUnique.mockResolvedValue({ status: 'PENDING', rowCount: 0, reportJobId: '77' })
    getJobMock.mockResolvedValue(BUILT)
    await expect(collect()).resolves.toBe('OK')
    expect(getJobMock).toHaveBeenLastCalledWith(CRED.secret, 'c1', '77', expect.any(Number))
    expect(createMock).not.toHaveBeenCalled()
    expect(lastLog()).toMatchObject({ reportJobId: null })
  })

  it('새 작업 번호는 폴링 전에 저장한다', async () => {
    createMock.mockResolvedValue(RUNNING)
    getJobMock.mockRejectedValue(apiError(500, true))
    await expect(collect()).resolves.toBe('FAILED')
    expect(logWrites()[0]).toEqual({ reportJobId: '77' })
    expect(log.upsert.mock.calls[0][0].create).toMatchObject({ status: 'PENDING' })
    expect(log.upsert.mock.invocationCallOrder[0]).toBeLessThan(
      getJobMock.mock.invocationCallOrder[0]
    )
    expect(lastLog()).not.toHaveProperty('reportJobId')
  })

  it.each([429, 500, undefined])(
    '작업 조회가 %s(429·500·시간 초과)로 실패하면 번호를 지키고 다음 실행이 이어받는다',
    async (status) => {
      log.findUnique.mockResolvedValue({ status: 'PENDING', rowCount: 0, reportJobId: '77' })
      getJobMock.mockRejectedValueOnce(apiError(status, true)).mockResolvedValue(BUILT)
      await expect(collect()).resolves.toBe('FAILED')
      expect(lastLog()).not.toHaveProperty('reportJobId')
      await expect(collect()).resolves.toBe('OK')
      expect(createMock).not.toHaveBeenCalled()
    }
  )

  it('작업이 없어졌으면(404) 새로 만든다', async () => {
    log.findUnique.mockResolvedValue({ status: 'PENDING', rowCount: 0, reportJobId: '77' })
    getJobMock.mockRejectedValue(apiError(404))
    await expect(collect()).resolves.toBe('OK')
    expect(createMock).toHaveBeenCalledTimes(1)
  })

  it('다운로드 본문이 끊기면 NONE 이 아니라 FAILED 이고 번호를 지킨다', async () => {
    log.findUnique.mockResolvedValue({ status: 'OK', rowCount: 5, reportJobId: '77' })
    getJobMock.mockResolvedValue(BUILT)
    downloadMock.mockRejectedValue(apiError(undefined, true))
    await expect(collect()).resolves.toBe('FAILED')
    expect(perf.deleteMany).not.toHaveBeenCalled()
    expect(lastLog()).not.toHaveProperty('reportJobId')
  })

  it.each(['10MB 초과', '허용하지 않는 주소', 'TSV 아님'])(
    '다시 받아도 같은 오류(%s)면 번호를 버린다',
    async (message) => {
      downloadMock.mockRejectedValue(apiError(undefined, false, undefined, message))
      await expect(collect()).resolves.toBe('FAILED')
      expect(lastLog()).toMatchObject({ reportJobId: null })
      log.findUnique.mockResolvedValue({ status: 'FAILED', rowCount: 0, reportJobId: null })
      await collect()
      expect(createMock).toHaveBeenCalledTimes(2)
      expect(getJobMock).not.toHaveBeenCalled()
    }
  )

  it('작업이 ERROR 로 끝나면 번호를 버린다', async () => {
    createMock.mockResolvedValue(RUNNING)
    getJobMock.mockResolvedValue({ reportJobId: 77, status: 'ERROR' })
    await expect(collect()).resolves.toBe('FAILED')
    expect(lastLog()).toMatchObject({ reportJobId: null })
  })

  it('응답 없는 호출도 마감 안에 끝난다', async () => {
    createMock.mockResolvedValue(RUNNING)
    getJobMock.mockResolvedValue(RUNNING)
    await expect(collect(item(), 30_000)).resolves.toBe('BUILDING')
    expect(getJobMock.mock.calls.length).toBeLessThanOrEqual(1)
    for (const t of [createMock.mock.calls[0][4], ...getJobMock.mock.calls.map((c) => c[3])]) {
      expect(t).toBeGreaterThanOrEqual(1_000)
      expect(t).toBeLessThanOrEqual(20_000)
    }
    expect(lastLog()).toMatchObject({ status: 'PENDING', reportJobId: '77' })
    expect(requestMock).not.toHaveBeenCalled()
    expect(perf.deleteMany).not.toHaveBeenCalled()
  })

  it('적재 뒤 시간이 모자라면 /stats 대조를 생략하고 상태는 OK 그대로다', async () => {
    const deadlineMs = Date.now() + 30_000
    perf.createMany.mockImplementation(async () => jest.setSystemTime(deadlineMs - 5_000))
    await expect(settle(collectItem('sp1', CRED, item(), { now: NOW, deadlineMs }))).resolves.toBe(
      'OK'
    )
    expect(downloadMock.mock.calls[0][3]).toBeLessThanOrEqual(20_000)
    expect(requestMock).not.toHaveBeenCalled()
    expect(lastLog().warning).toContain('시간 부족')
    expect(lastLog()).not.toHaveProperty('status')
    expect(statusWrite()).toMatchObject({ status: 'OK' })
  })

  it('/stats 와 다르면 일지에 경고를 남긴다', async () => {
    perf.groupBy.mockResolvedValue([{ campaignId: 'cmp-1', _sum: { clicks: 3, cost: 1100 } }])
    requestMock.mockResolvedValue({ data: [{ id: 'cmp-1', clkCnt: 3, salesAmt: 5000 }] })
    await expect(collect()).resolves.toBe('OK')
    expect(lastLog()).toEqual({ warning: expect.stringContaining('비용 /stats 5000 ≠ 적재 1100') })
    expect(statusWrite()).toMatchObject({ status: 'OK' })
    expect(requestMock.mock.calls[0][4]).toMatchObject({
      query: { ids: 'cmp-1', timeRange: '{"since":"2026-11-15","until":"2026-11-15"}' },
    })
    expect(entity.findMany.mock.calls[0][0].where).toMatchObject({ campaignType: 'SHOPPING' })
  })

  it('NONE 인데 /stats 에 실적이 있으면 경고한다', async () => {
    createMock.mockResolvedValue({ reportJobId: 1, status: 'NONE' })
    requestMock.mockResolvedValue({ data: [{ id: 'cmp-1', clkCnt: 3 }] })
    await expect(collect()).resolves.toBe('NONE')
    expect(lastLog().warning).toBeDefined()
  })

  it('구매 대조는 AD_CONVERSION purchase 만 합산한다', async () => {
    downloadMock.mockResolvedValue([])
    await collect(item('AD_CONVERSION'))
    expect(conv.groupBy.mock.calls[0][0].where).toMatchObject({
      reportType: 'AD_CONVERSION',
      convType: 'purchase',
    })
    expect(entity.findMany.mock.calls[0][0].where).not.toHaveProperty('campaignType')
  })

  it.each([
    ['캠페인 메타데이터 없음', () => entity.findMany.mockResolvedValue([])],
    ['/stats 대조 실패', () => requestMock.mockRejectedValue(apiError(500, true))],
  ])('대조를 못 하면 %s 경고만 남긴다', async (warning, arrange) => {
    arrange()
    await expect(collect()).resolves.toBe('OK')
    expect(lastLog()).toEqual({ warning: expect.stringContaining(warning) })
  })

  it('/stats 대조 실패 경고에는 마스킹한 사유를 붙인다', async () => {
    requestMock.mockRejectedValue(new Error('한도 초과 authtoken=abc123secret'))
    await collect()
    expect(lastLog().warning).toContain('/stats 대조 실패: 한도 초과')
    expect(lastLog().warning).not.toContain('abc123secret')
  })

  it('검색어 전환은 /stats 를 부르지 않는다', async () => {
    downloadMock.mockResolvedValue([])
    await collect(item('SHOPPINGKEYWORD_CONVERSION_DETAIL'))
    expect(requestMock).not.toHaveBeenCalled()
  })
})

describe('runNaverAdsCollect', () => {
  beforeEach(() => downloadMock.mockResolvedValue([]))

  it('마감이 가까우면 남은 항목을 시작하지 않는다', async () => {
    state.findUnique.mockResolvedValue(null)
    await expect(run(1000)).resolves.toMatchObject({ processed: 0, remaining: 21 })
    expect(createMock).not.toHaveBeenCalled()
    expect(syncMock).not.toHaveBeenCalled()
    expect(backfillMock).not.toHaveBeenCalled()
  })

  it('실패하는 계정이 다른 계정을 굶기지 않는다', async () => {
    accounts('c1', 'c2')
    createMock.mockImplementation(async (_s, customerId) => {
      if (customerId === 'c1') throw apiError(500, true)
      return BUILT
    })
    const r = await run()
    // 보고서 종류 3개 × 2번
    expect(createdFor().filter((c) => c === 'c1')).toHaveLength(6)
    expect(r.ok + r.none).toBe(21)
    expect(r).toMatchObject({ failed: 6, remaining: 15 })
  })

  it('한 보고서 종류만 실패하면 같은 계정의 다른 종류는 계속 받는다', async () => {
    createMock.mockImplementation(async (_s, _c, reportType) => {
      if (reportType === 'SHOPPINGKEYWORD_DETAIL') throw apiError(500, true)
      return BUILT
    })
    const r = await run()
    const dates = (type: ReportType) =>
      createMock.mock.calls.filter((c) => c[2] === type).map((c) => c[3])
    expect(dates('SHOPPINGKEYWORD_DETAIL')).toHaveLength(2)
    expect(dates('AD_CONVERSION')).toHaveLength(7)
    expect(dates('SHOPPINGKEYWORD_CONVERSION_DETAIL')).toHaveLength(7)
    expect(r).toMatchObject({ failed: 2, remaining: 5 })
  })

  it('계정을 번갈아 처리한다', async () => {
    accounts('c1', 'c2')
    await run()
    expect(createdFor().slice(0, 4)).toEqual(['c1', 'c2', 'c1', 'c2'])
  })

  it('일지는 Space·계정별로 읽고 DB 날짜를 문자열로 바꾼다', async () => {
    log.findMany.mockResolvedValue([
      {
        customerId: 'c1',
        date: ymdToDate('2026-11-16'),
        reportType: 'SHOPPINGKEYWORD_DETAIL',
        status: 'OK',
        fetchedAt: NOW,
      },
    ])
    await expect(run()).resolves.toMatchObject({ processed: 20 })
    expect(log.findMany.mock.calls[0][0].where).toEqual({
      spaceId: 'sp1',
      customerId: 'c1',
      OR: [{ date: { gte: ymdToDate('2026-11-10') } }, { status: { in: ['PENDING', 'FAILED'] } }],
    })
  })

  it('동기화가 계속 느려도 백필은 실행마다 진행한다', async () => {
    const saved = {
      backfillCampaignsDone: [] as string[],
      backfillDoneAt: null as Date | null,
    }
    state.findUnique.mockImplementation(async () => ({ ...saved }))
    state.upsert.mockImplementation(async () => ({
      backfillCampaignsDone: [...saved.backfillCampaignsDone],
    }))
    state.update.mockImplementation(async ({ data }) => {
      if (data.backfillCampaignsDone)
        saved.backfillCampaignsDone.push(data.backfillCampaignsDone.push)
      if (data.backfillDoneAt) saved.backfillDoneAt = data.backfillDoneAt
    })
    requestMock.mockImplementation(async (_s, _c, _m, path, o) => {
      if (path === '/ncc/campaigns')
        return ['cmp-1', 'cmp-2', 'cmp-3'].map((nccCampaignId) => ({ nccCampaignId }))
      if (o.query.id) await sleep(5_000)
      return { data: [] }
    })
    syncMock.mockImplementation(async (_s, _c, _id, o) => {
      await sleep(o.deadlineMs - Date.now())
      return { complete: false }
    })
    backfillMock.mockImplementation(jest.requireActual('../backfill').enqueueNaverAdsBackfill)

    for (const n of [1, 2, 3]) {
      await run()
      expect(saved.backfillCampaignsDone).toHaveLength(n)
      expect(log.createMany).toHaveBeenCalledTimes(n)
    }
    expect(saved.backfillDoneAt).toEqual(NOW)
    const listOrders = requestMock.mock.calls.flatMap((c, i) =>
      c[3] === '/ncc/campaigns' ? [requestMock.mock.invocationCallOrder[i]] : []
    )
    listOrders.forEach((order, i) =>
      expect(order).toBeLessThan(syncMock.mock.invocationCallOrder[i])
    )
    const statIds = requestMock.mock.calls.map((c) => c[4]?.query?.id).filter(Boolean)
    expect(statIds).toEqual(['cmp-1', 'cmp-2', 'cmp-3'].flatMap((id) => Array(4).fill(id)))
  })

  // 준비를 마감까지 다 쓰는 mock. 넘겨받은 마감(실행 시작 기준 ms)을 계정별로 기록한다.
  const slowPrep = () => {
    const start = Date.now()
    const given: Record<string, number> = {}
    backfillMock.mockImplementation(async ({ customerId, deadlineMs }) => {
      given[customerId] = deadlineMs - start
      await sleep(deadlineMs - Date.now())
      return { campaigns: 1, done: 0, finished: false, enqueued: 0 }
    })
    state.findUnique.mockResolvedValue(null)
    return given
  }

  it('준비가 느린 계정이 수집을 굶기지 않는다', async () => {
    accounts('c1', 'c2')
    const given = slowPrep()
    await run()
    expect(given.c1).toBeLessThanOrEqual(40_000)
    expect(given.c2).toBeLessThanOrEqual(80_000)
    expect(createdFor()).toContain('c2')
  })

  it('준비 상한을 다 쓰면 남은 계정의 동기화·백필은 건너뛰고 대기열만 만든다', async () => {
    accounts('c1', 'c2', 'c3')
    const given = slowPrep()
    await run()
    expect(Object.keys(given)).toEqual(['c1', 'c2'])
    expect(syncMock).not.toHaveBeenCalled()
    expect(createdFor()).toContain('c3')
  })

  it('백필이 끝나지 않은 계정은 자동 백필하고, 끝난 계정은 부르지 않는다', async () => {
    state.findUnique.mockResolvedValue({ backfillDoneAt: null })
    syncMock.mockResolvedValue({ complete: false })
    await run()
    expect(backfillMock).toHaveBeenCalledTimes(1)
    backfillMock.mockClear()
    state.findUnique.mockResolvedValue({ backfillDoneAt: NOW })
    await run()
    expect(backfillMock).not.toHaveBeenCalled()
  })

  it('백필이 실패해도 일반 수집은 하고, 다음 실행이 백필을 다시 시도한다', async () => {
    state.findUnique.mockResolvedValue({ backfillDoneAt: null })
    backfillMock.mockRejectedValue(new Error('token=abc123secret'))
    const r = await run()
    expect(r.ok + r.none).toBeGreaterThan(0)
    expect(r.backfill[0]).toMatchObject({ customerId: 'c1', error: 'token=[redacted]' })
    await run()
    expect(backfillMock).toHaveBeenCalledTimes(2)
  })

  it('자격증명이 없는 Space 는 건너뛰고 사유를 남긴다', async () => {
    loadCredMock.mockRejectedValue(new Error('자격증명 없음'))
    await expect(run()).resolves.toMatchObject({
      targets: 0,
      skipped: [{ spaceId: 'sp1', reason: '자격증명 없음' }],
    })
    expect(db.deckInstance.findMany.mock.calls[0][0].where).toEqual({
      deckAppId: 'naver-ads',
      isActive: true,
    })
  })

  it('복호화한 자격증명 id 를 결과에 남긴다', async () => {
    await expect(run()).resolves.toMatchObject({ targets: 1, decryptedCredentialIds: ['ncred'] })
  })
})
