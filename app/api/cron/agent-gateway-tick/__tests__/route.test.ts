/** @jest-environment node */
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { pendingInboxIds, processInbox } from '@/lib/agent/turns/inbox'
import { deliverReply } from '@/lib/agent/turns/reply'
import { drainThread, reapExpired, stalledThreads } from '@/lib/agent/turns/queue'
import { stuckLanes } from '@/lib/agent/turns/lane'
import { sendSystemNotification } from '@/lib/slack/send-notification'
import { GET } from '../route'

jest.mock('@/lib/prisma', () => ({
  prisma: {
    cronRun: { create: jest.fn(), findFirst: jest.fn() },
    agentTurn: { findMany: jest.fn(), count: jest.fn() },
  },
}))
jest.mock('@/lib/agent/turns/inbox', () => ({
  pendingInboxIds: jest.fn(),
  processInbox: jest.fn(),
}))
jest.mock('@/lib/agent/turns/reply', () => ({ deliverReply: jest.fn() }))
jest.mock('@/lib/agent/turns/queue', () => ({
  RUNNING_TTL_MS: { workdeck: 150_000, hermes: 1_260_000 },
  reapExpired: jest.fn(),
  stalledThreads: jest.fn(),
  drainThread: jest.fn(),
}))
jest.mock('@/lib/agent/turns/lane', () => ({ stuckLanes: jest.fn() }))
jest.mock('@/lib/slack/send-notification', () => ({ sendSystemNotification: jest.fn() }))
jest.mock('@/lib/agent/turns/workdeck-executor', () => ({ runAndFinishTurn: jest.fn() }))

const inboxIds = pendingInboxIds as jest.Mock
const process_ = processInbox as jest.Mock
const reap = reapExpired as jest.Mock
const stalled = stalledThreads as jest.Mock
const drain = drainThread as jest.Mock
const deliver = deliverReply as jest.Mock
const findTurns = prisma.agentTurn.findMany as jest.Mock

const call = () =>
  GET(
    new NextRequest('http://localhost/api/cron/agent-gateway-tick', {
      headers: { authorization: 'Bearer s' },
    })
  )

let skew = 0
const realNow = Date.now.bind(Date)
beforeEach(() => {
  jest.resetAllMocks()
  process.env.CRON_SECRET = 's'
  skew = 0
  jest.spyOn(Date, 'now').mockImplementation(() => realNow() + skew)
  inboxIds.mockResolvedValue([])
  reap.mockResolvedValue([])
  stalled.mockResolvedValue([])
  ;(stuckLanes as jest.Mock).mockResolvedValue([])
  findTurns.mockResolvedValue([])
  ;(prisma.agentTurn.count as jest.Mock).mockResolvedValue(0)
})
afterEach(() => jest.restoreAllMocks())

it('기한 지난 작업을 정리한 뒤 같은 실행에서 시간 초과 답장을 게시한다', async () => {
  const order: string[] = []
  reap.mockImplementation(async () => {
    order.push('reap')
    return [{ id: 't1' }]
  })
  findTurns.mockImplementation(async () => {
    order.push('select-replies')
    return [{ id: 't1' }]
  })
  deliver.mockImplementation(async (id: string) => {
    order.push(`deliver:${id}`)
    return 'posted'
  })
  const body = await (await call()).json()
  expect(order).toEqual(['reap', 'select-replies', 'deliver:t1'])
  expect(body).toMatchObject({ reaped: 1, replies: 1, skippedForBudget: 0 })
})

it('답장 선택은 상태로 한다: PENDING·UNKNOWN, 점유 만료된 POSTING 만(NEEDS_REVIEW 제외)', async () => {
  ;(prisma.agentTurn.count as jest.Mock).mockResolvedValue(2)
  const body = await (await call()).json()
  const where = findTurns.mock.calls[0][0].where
  expect(JSON.stringify(where)).toContain('PENDING')
  expect(JSON.stringify(where)).toContain('UNKNOWN')
  expect(JSON.stringify(where)).not.toContain('NEEDS_REVIEW')
  expect(where.OR[1]).toMatchObject({
    replyStatus: 'POSTING',
    replyLeaseUntil: { lt: expect.any(Date) },
  })
  expect(body.needsReview).toBe(2)
})

it('남은 시간 부족 → drainThread 미호출, skippedForBudget>0', async () => {
  inboxIds.mockImplementation(async () => {
    skew = 200_000 // 단계가 오래 걸려 남은 시간이 80초만 남는다
    return []
  })
  stalled.mockResolvedValue([
    { spaceId: 's', channelId: 'c', threadTs: '1', oldestQueuedAt: new Date() },
  ])
  const body = await (await call()).json()
  expect(drain).not.toHaveBeenCalled()
  expect(body.skippedForBudget).toBeGreaterThan(0)
})

it('느린 스레드 3개 — 가장 오래 기다린 스레드부터 재개', async () => {
  const th = (n: number) => ({
    spaceId: 's',
    channelId: 'c',
    threadTs: `${n}`,
    oldestQueuedAt: new Date(n),
  })
  stalled.mockResolvedValue([th(1), th(2), th(3)])
  drain.mockImplementation(async () => {
    skew += 140_000 // 스레드 하나가 140초를 쓴다
  })
  const body = await (await call()).json()
  expect(drain.mock.calls.map((c) => c[0].threadTs)).toEqual(['1'])
  expect(body.resumed).toBe(1)
  expect(body.skippedForBudget).toBe(2)
})

it('하나의 deadline 을 모든 단계에 넘긴다', async () => {
  inboxIds.mockResolvedValue(['i1'])
  stalled.mockResolvedValue([
    { spaceId: 's', channelId: 'c', threadTs: '1', oldestQueuedAt: new Date() },
  ])
  await call()
  const d = process_.mock.calls[0][1]
  expect(reap.mock.calls[0][0]).toBe(d)
  expect(drain.mock.calls[0][1]).toBe(d)
})

it('남은 시간 부족 → reap 단계도 건너뛰고 skippedForBudget 에 센다', async () => {
  inboxIds.mockImplementation(async () => {
    skew = 270_000
    return []
  })
  const body = await (await call()).json()
  expect(reap).not.toHaveBeenCalled()
  expect(body.skippedForBudget).toBeGreaterThan(0)
})

it('막힌 Hermes 칸이 있으면 Slack 으로 알리고, 최근에 알렸으면 다시 알리지 않는다', async () => {
  ;(stuckLanes as jest.Mock).mockResolvedValue([{ agentId: 'ag1', lane: 'all', uncertainAt: null }])
  ;(prisma.cronRun.findFirst as jest.Mock).mockResolvedValue(null)
  ;(sendSystemNotification as jest.Mock).mockResolvedValue(true)
  const body = await (await call()).json()
  expect(sendSystemNotification).toHaveBeenCalledTimes(1)
  expect(body).toMatchObject({ stuckLanes: 1, laneAlerted: true })
  ;(sendSystemNotification as jest.Mock).mockClear()
  ;(prisma.cronRun.findFirst as jest.Mock).mockResolvedValue({ id: 'r1' })
  expect(await (await call()).json()).toMatchObject({ stuckLanes: 1, laneAlerted: false })
  expect(sendSystemNotification).not.toHaveBeenCalled()
})

it('막힌 칸 조회가 실패해도 앞 단계 결과는 그대로 돌려준다', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  ;(stuckLanes as jest.Mock).mockRejectedValue(new Error('db'))
  const body = await (await call()).json()
  expect(body).toMatchObject({ stuckLanes: 0, laneAlerted: false })
})
