import { BACKFILL_CAMPAIGN_MIN_MS, enqueueNaverAdsBackfill } from '../backfill'
import { prisma } from '@/lib/prisma'
import { naverRequest } from '@/lib/agent/integrations/naver-searchad'

const tx = {
  naverAdCollectionLog: { createMany: jest.fn() },
  naverAdAccountState: { update: jest.fn() },
}
jest.mock('@/lib/prisma', () => ({
  prisma: {
    $transaction: jest.fn(),
    naverAdAccountState: { upsert: jest.fn(), updateMany: jest.fn(), update: jest.fn() },
    naverAdEntity: { findMany: jest.fn() },
  },
}))
jest.mock('@/lib/agent/integrations/naver-searchad', () => ({ naverRequest: jest.fn() }))

const naverRequestMock = naverRequest as jest.Mock
const transactionMock = prisma.$transaction as jest.Mock
const stateUpsertMock = prisma.naverAdAccountState.upsert as jest.Mock
const stateUpdateManyMock = prisma.naverAdAccountState.updateMany as jest.Mock
const stateUpdateMock = prisma.naverAdAccountState.update as jest.Mock
const createManyMock = tx.naverAdCollectionLog.createMany
const pushMock = tx.naverAdAccountState.update

const NOW = new Date('2026-12-31T19:00:00Z') // KST 2027-01-01 04:00
const CRED = {
  id: 'c1',
  secret: { apiKey: 'k', secretKey: 's' },
  config: { managerCustomerId: '1', customers: {} },
}
const WHERE = { spaceId_customerId: { spaceId: 'sp1', customerId: '4409937' } }

let campaigns: unknown
let daily: (query: Record<string, string>) => unknown[]
const statCalls = () =>
  naverRequestMock.mock.calls.filter((c) => c[3] === '/stats').map((c) => c[4].query)
const run = (deadlineMs = Date.now() + 200_000) =>
  enqueueNaverAdsBackfill({
    spaceId: 'sp1',
    cred: CRED,
    customerId: '4409937',
    now: NOW,
    deadlineMs,
  })
const rows = () => createManyMock.mock.calls.flatMap((c) => c[0].data)

beforeEach(() => {
  jest.resetAllMocks()
  campaigns = [{ nccCampaignId: 'cmp-1' }]
  daily = () => []
  naverRequestMock.mockImplementation(async (_s, _c, _m, path, o) =>
    path === '/stats' ? { data: daily(o.query) } : campaigns
  )
  stateUpsertMock.mockResolvedValue({ backfillCampaignsDone: [] })
  transactionMock.mockImplementation(async (fn) => fn(tx))
  createManyMock.mockImplementation(async ({ data }) => ({ count: data.length }))
})

// 지정한 날이 조회 구간에 들어 있을 때만 그 행을 돌려준다(네이버처럼).
const only = (days: { dateStart: string; salesAmt: number; ccnt: number }[]) => {
  daily = (q) => {
    const { since, until } = JSON.parse(q.timeRange)
    return days.filter((d) => d.dateStart >= since && d.dateStart <= until)
  }
}

it('활동일만 보고서 종류별 PENDING 으로 넣는다', async () => {
  only([
    { dateStart: '2026-11-21', salesAmt: 5000, ccnt: 0 },
    { dateStart: '2026-11-22', salesAmt: 0, ccnt: 0 },
  ])
  await expect(run()).resolves.toMatchObject({ enqueued: 3 })
  expect(createManyMock.mock.calls[0][0].skipDuplicates).toBe(true)
  expect(rows()).toHaveLength(3)
  expect(new Set(rows().map((r) => r.reportType)).size).toBe(3)
  for (const r of rows())
    expect(r).toMatchObject({
      spaceId: 'sp1',
      customerId: '4409937',
      date: new Date('2026-11-21T00:00:00Z'),
      status: 'PENDING',
    })
})

it('클릭 0 이어도 전환이 있는 날은 넣는다', async () => {
  only([{ dateStart: '2026-11-30', salesAmt: 0, ccnt: 1 }])
  await run()
  expect(rows()).toHaveLength(3)
})

it('92일씩 나눠 조회한다', async () => {
  await run()
  const queries = statCalls()
  expect(queries).toHaveLength(4)
  const ranges = queries.map((q) => JSON.parse(q.timeRange))
  for (const q of queries) {
    expect(q).toMatchObject({ id: 'cmp-1', fields: '["salesAmt","ccnt"]', timeIncrement: '1' })
    expect(q).not.toHaveProperty('ids')
  }
  const day = (s: string) => Date.parse(s) / 86_400_000
  for (const [i, r] of ranges.entries()) {
    expect(day(r.until) - day(r.since) + 1).toBeLessThanOrEqual(92)
    if (i) expect(day(r.since)).toBe(day(ranges[i - 1].until) + 1)
  }
  expect(ranges[0].since).toBe('2026-01-01')
  expect(ranges[3].until).toBe('2026-12-31')
})

it('보관 한도 밖 종류는 넣지 않는다', async () => {
  only([{ dateStart: '2026-09-23', salesAmt: 100, ccnt: 0 }]) // 100일 전
  await run()
  expect(
    rows()
      .map((r) => r.reportType)
      .sort()
  ).toEqual(['AD_CONVERSION', 'SHOPPINGKEYWORD_DETAIL'])
})

it('캠페인마다 진행을 저장하고, 전부 끝나면 완료 시각을 적는다', async () => {
  campaigns = [{ nccCampaignId: 'cmp-1' }, { nccCampaignId: 'cmp-2' }]
  await expect(run()).resolves.toEqual({ campaigns: 2, done: 2, finished: true, enqueued: 0 })
  expect(createManyMock).toHaveBeenCalledTimes(2)
  expect(pushMock.mock.calls.map((c) => c[0])).toEqual(
    ['cmp-1', 'cmp-2'].map((push) => ({ where: WHERE, data: { backfillCampaignsDone: { push } } }))
  )
  expect(transactionMock).toHaveBeenCalledTimes(2)
  expect(stateUpdateMock).toHaveBeenCalledWith({ where: WHERE, data: { backfillDoneAt: NOW } })
})

it('끝낸 캠페인은 다시 조회하지 않는다', async () => {
  campaigns = [{ nccCampaignId: 'cmp-1' }, { nccCampaignId: 'cmp-2' }]
  stateUpsertMock.mockResolvedValue({ backfillCampaignsDone: ['cmp-1'] })
  await expect(run()).resolves.toMatchObject({ done: 2, finished: true })
  expect(statCalls().map((q) => q.id)).toEqual(['cmp-2', 'cmp-2', 'cmp-2', 'cmp-2'])
})

it('/stats 가 실패하면 앞 캠페인 진행은 남고 완료로 적지 않는다', async () => {
  campaigns = [{ nccCampaignId: 'cmp-1' }, { nccCampaignId: 'cmp-2' }]
  daily = (q) => {
    if (q.id === 'cmp-2') throw new Error('boom')
    return []
  }
  await expect(run()).rejects.toThrow('boom')
  expect(pushMock).toHaveBeenCalledTimes(1)
  expect(stateUpdateMock).not.toHaveBeenCalled()
})

it('시간이 모자라면 다음 캠페인을 시작하지 않는다', async () => {
  await expect(run(Date.now() + BACKFILL_CAMPAIGN_MIN_MS - 1000)).resolves.toEqual({
    campaigns: 1,
    done: 0,
    finished: false,
    enqueued: 0,
  })
  expect(statCalls()).toHaveLength(0)
  expect(stateUpdateMock).not.toHaveBeenCalled()
})

it('첫 시도 시각은 한 번만 적는다', async () => {
  await run()
  expect(stateUpdateManyMock).toHaveBeenCalledWith({
    where: { spaceId: 'sp1', customerId: '4409937', backfillStartedAt: null },
    data: { backfillStartedAt: NOW },
  })
  expect(stateUpsertMock.mock.calls[0][0].update).not.toHaveProperty('backfillStartedAt')
})

it('캠페인이 0개면 바로 완료로 적는다', async () => {
  campaigns = []
  await expect(run(Date.now())).resolves.toEqual({
    campaigns: 0,
    done: 0,
    finished: true,
    enqueued: 0,
  })
  expect(statCalls()).toHaveLength(0)
  expect(stateUpdateMock).toHaveBeenCalledWith({ where: WHERE, data: { backfillDoneAt: NOW } })
})

it('캠페인 목록을 직접 받고, 못 받으면 아무것도 적지 않는다', async () => {
  naverRequestMock.mockRejectedValue(new Error('down'))
  await expect(run()).rejects.toThrow('down')
  expect(naverRequestMock.mock.calls[0][3]).toBe('/ncc/campaigns')
  expect(prisma.naverAdEntity.findMany).not.toHaveBeenCalled()
  expect(createManyMock).not.toHaveBeenCalled()
  expect(pushMock).not.toHaveBeenCalled()
  expect(stateUpdateMock).not.toHaveBeenCalled()
})

it.each([null, [{ name: 'id 없음' }]])(
  '캠페인 목록 형식이 틀리면 완료로 적지 않는다: %j',
  async (response) => {
    campaigns = response
    await expect(run()).rejects.toThrow('/ncc/campaigns 응답 형식 오류')
    expect(stateUpdateMock).not.toHaveBeenCalled()
  }
)
