/** @jest-environment node */
import { NextRequest } from 'next/server'
import { resolveRequestedSpaceContext } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { expirePendingActions } from '@/lib/agent/actions/execute'
import { GET } from '../route'

jest.mock('@/lib/api-helpers', () => ({
  resolveRequestedSpaceContext: jest.fn(async () => ({ space: { id: 'a' }, role: 'MEMBER' })),
  errorResponse: (error: string, status: number) => Response.json({ error }, { status }),
}))
jest.mock('@/lib/worker-auth', () => ({}))
jest.mock('@/lib/agent/actions/create', () => ({}))
jest.mock('@/lib/agent/actions/execute', () => ({ expirePendingActions: jest.fn() }))
jest.mock('@/lib/prisma', () => ({
  prisma: {
    agentPendingAction: { count: jest.fn(), findMany: jest.fn() },
    $transaction: (ops: Promise<unknown>[]) => Promise.all(ops),
  },
}))

const query = (params = 'status=PENDING&limit=4') =>
  GET(new NextRequest('http://x/api/agent/actions?view=indicator&' + params))

const rows = ['b', 'a', 'a', 'a', 'a', 'a'].map((spaceId, i) => ({
  spaceId,
  id: String(i),
  deckKey: 'inquiry',
  createdAt: new Date(),
  summary: '고객@private.test 문의 답장',
  actionType: i === 1 ? 'inquiry.reply.send' : 'unknown',
  payload: {
    conversationId: 'conv1',
    messageId: 'msg1',
    replyCycle: 0,
    bodySha256: 'a'.repeat(64),
    recipientHash: 'private',
    requiresWebReview: true,
  },
}))
beforeEach(() => {
  jest.clearAllMocks()
  ;(prisma.agentPendingAction.count as jest.Mock).mockImplementation(
    async ({ where }) => rows.filter((r) => r.spaceId === where.spaceId).length
  )
  ;(prisma.agentPendingAction.findMany as jest.Mock).mockImplementation(async ({ where, take }) =>
    rows.filter((r) => r.spaceId === where.spaceId).slice(0, take)
  )
})

it('현재 Space의 유효한 대기만 세고 최근 4건의 고정 제목과 전용 경로만 노출한다', async () => {
  const res = await query()
  const data = await res.json()
  expect(resolveRequestedSpaceContext).toHaveBeenCalledWith(null)
  const where = { spaceId: 'a', status: 'PENDING', expiresAt: { gt: expect.any(Date) } }
  expect(prisma.agentPendingAction.count).toHaveBeenCalledWith({ where })
  expect(prisma.agentPendingAction.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where,
      take: 4,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    })
  )
  expect(expirePendingActions).not.toHaveBeenCalled()
  expect(data.total).toBe(5)
  expect(data.items.map((r: { id: string }) => r.id)).toEqual(['1', '2', '3', '4'])
  expect(data.items[0]).toEqual({
    id: '1',
    deckKey: 'inquiry',
    safeSummary: '문의 답장 발송',
    reviewOnlyPath: '/d/inquiry/c/conv1',
    createdAt: expect.any(String),
  })
  expect(data.items[1].safeSummary).toBe('승인 요청')
  expect(JSON.stringify(data)).not.toMatch(/private|payload|고객/)
  expect(res.headers.get('cache-control')).toContain('no-store')
})

it('허브는 수량만 조회한다', async () => {
  expect(await (await query('status=PENDING&limit=0')).json()).toEqual({ total: 5, items: [] })
  expect(prisma.agentPendingAction.findMany).not.toHaveBeenCalled()
})
it.each(['status=EXECUTED', 'status=PENDING&limit=200'])('잘못된 조회 %s', async (params) => {
  expect((await query(params)).status).toBe(400)
})
it.each([401, 403, 404])('인증·공간 오류 %i는 조회 전에 반환한다', async (status) => {
  ;(resolveRequestedSpaceContext as jest.Mock).mockResolvedValueOnce({
    error: new Response(null, { status }),
  })
  expect((await query()).status).toBe(status)
  expect(prisma.agentPendingAction.count).not.toHaveBeenCalled()
})
