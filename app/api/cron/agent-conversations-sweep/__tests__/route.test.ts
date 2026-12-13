/** @jest-environment node */
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { purgeableTurnIds } from '@/lib/agent/turns/queue'
import { GET } from '../route'

jest.mock('@/lib/prisma', () => ({
  prisma: {
    cronRun: { create: jest.fn() },
    agentConversation: { deleteMany: jest.fn() },
    slackEventInbox: { deleteMany: jest.fn() },
    agentTurn: { deleteMany: jest.fn() },
    agentJob: { deleteMany: jest.fn() },
  },
}))
jest.mock('@/lib/agent/turns/queue', () => ({ purgeableTurnIds: jest.fn() }))

const p = prisma as unknown as {
  agentConversation: { deleteMany: jest.Mock }
  slackEventInbox: { deleteMany: jest.Mock }
  agentTurn: { deleteMany: jest.Mock }
  agentJob: { deleteMany: jest.Mock }
}
const purgeable = purgeableTurnIds as jest.Mock

beforeEach(() => {
  jest.resetAllMocks()
  process.env.CRON_SECRET = 's'
  p.agentConversation.deleteMany.mockResolvedValue({ count: 1 })
  p.slackEventInbox.deleteMany.mockResolvedValue({ count: 2 })
  p.agentJob.deleteMany.mockResolvedValue({ count: 3 })
})

it('수신함은 DONE·IGNORED 만 7일 뒤 지운다(FAILED 는 조사용으로 남긴다), 종료 작업은 purgeableTurnIds 만 지운다', async () => {
  purgeable.mockResolvedValueOnce(['t1', 't2']).mockResolvedValueOnce([])
  p.agentTurn.deleteMany.mockResolvedValue({ count: 2 })
  const res = await GET(
    new NextRequest('http://localhost/api/cron/agent-conversations-sweep', {
      headers: { authorization: 'Bearer s' },
    })
  )
  expect(await res.json()).toMatchObject({
    deleted: 1,
    inboxDeleted: 2,
    turnsDeleted: 2,
    jobsDeleted: 3,
  })
  const inboxWhere = p.slackEventInbox.deleteMany.mock.calls[0][0].where
  expect(inboxWhere.status).toEqual({ in: ['DONE', 'IGNORED'] })
  const ageMs = Date.now() - inboxWhere.createdAt.lt.getTime()
  expect(Math.abs(ageMs - 7 * 24 * 3600_000)).toBeLessThan(60_000)
  expect(p.agentTurn.deleteMany).toHaveBeenCalledWith({
    where: { id: { in: ['t1', 't2'] }, status: { in: ['DONE', 'FAILED'] } },
  })
})

it('Job 은 종료 30일 + 남은 턴 없음 + 남은 예약 없음일 때만 지운다', async () => {
  purgeable.mockResolvedValue([])
  await GET(
    new NextRequest('http://localhost/api/cron/agent-conversations-sweep', {
      headers: { authorization: 'Bearer s' },
    })
  )
  const where = p.agentJob.deleteMany.mock.calls[0][0].where
  expect(where.status).toEqual({ in: ['DONE', 'FAILED', 'CANCELED'] })
  expect(where.turns).toEqual({ none: {} })
  expect(where.creditReservedMicroUsd).toBe(0)
  const ageMs = Date.now() - where.finishedAt.lt.getTime()
  expect(Math.abs(ageMs - 30 * 24 * 3600_000)).toBeLessThan(60_000)
})
