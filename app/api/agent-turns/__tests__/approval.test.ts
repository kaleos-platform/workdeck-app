/** @jest-environment node */
import type { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAgentWorker } from '@/lib/agent/turns/worker'
import { deliverJobCard } from '@/lib/agent/jobs/card'
import { POST } from '../[turnId]/approval/route'
import { GET } from '../[turnId]/route'

const mockAfter: Promise<unknown>[] = []
const flush = () => Promise.all(mockAfter.splice(0))
jest.mock('next/server', () => {
  class Res {
    status: number
    headers: Map<string, string>
    constructor(
      public body: unknown,
      init?: { status?: number; headers?: Record<string, string> }
    ) {
      this.status = init?.status ?? 200
      this.headers = new Map(Object.entries(init?.headers ?? {}))
    }
    async json() {
      return this.body
    }
    static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
      return new Res(body, init)
    }
  }
  return {
    after: (fn: () => unknown) => {
      mockAfter.push(Promise.resolve().then(fn))
    },
    NextResponse: Res,
  }
})
jest.mock('@/lib/prisma', () => ({
  prisma: { agentTurn: { findFirst: jest.fn(), updateMany: jest.fn() }, $transaction: jest.fn() },
}))
jest.mock('@/lib/agent/turns/worker', () => ({ requireAgentWorker: jest.fn() }))
jest.mock('@/lib/agent/turns/lane', () => ({
  ...jest.requireActual('@/lib/agent/turns/lane'),
  resolveLane: jest.fn(async () => 'trusted'),
}))
jest.mock('@/lib/agent/jobs/card', () => ({ deliverJobCard: jest.fn() }))
jest.mock('@/lib/agent/audit', () => ({
  startToolAudit: jest.fn(async () => 'aud1'),
  finishToolAudit: jest.fn(),
}))

const worker = requireAgentWorker as jest.Mock
const findTurn = prisma.agentTurn.findFirst as jest.Mock
const updateMany = prisma.agentTurn.updateMany as jest.Mock
const tx = prisma.$transaction as jest.Mock
const exec = jest.fn()

const KEY = 'a'.repeat(32)
const KEY2 = 'b'.repeat(32)
const req = (body?: unknown) =>
  ({
    headers: new Headers(),
    json: async () => {
      if (body === undefined) throw new Error('no body')
      return body
    },
  }) as unknown as NextRequest
const ctx = { params: Promise.resolve({ turnId: 't1' }) }
const requested = (over: object = {}) => ({
  event: 'requested',
  key: KEY,
  description: 'Notion 쓰기',
  command: 'curl -X POST `id` & <@U1>',
  ...over,
})
const turnRow = (over: object = {}) => ({
  id: 't1',
  spaceId: 'sp1',
  workId: 'wk1',
  status: 'RUNNING',
  jobId: 'job1',
  pendingApproval: null,
  ...over,
})

beforeEach(() => {
  jest.resetAllMocks()
  mockAfter.length = 0
  worker.mockResolvedValue({ agentId: 'ag1', spaceId: 'sp1', tokenId: 'wt1', lane: 'trusted' })
  findTurn.mockResolvedValue(turnRow())
  exec.mockResolvedValue(1)
  updateMany.mockResolvedValue({ count: 1 })
  tx.mockImplementation(async (fn: (t: unknown) => unknown) =>
    fn({
      $executeRaw: exec,
      $queryRaw: jest.fn().mockResolvedValue([{ status: 'RUNNING' }]),
      agentTurn: { updateMany },
    })
  )
})

describe('POST approval — requested', () => {
  it('trusted 칸 토큰이 아니면 403', async () => {
    worker.mockResolvedValue({ agentId: 'ag1', spaceId: 'sp1', tokenId: 'wt1', lane: 'all' })
    expect((await POST(req(requested()), ctx)).status).toBe(403)
    expect(findTurn).not.toHaveBeenCalled()
  })
  it('인증 실패는 그대로 돌려준다', async () => {
    worker.mockResolvedValue({ error: { status: 401 } })
    expect((await POST(req(requested()), ctx)).status).toBe(401)
  })
  it('다른 칸·다른 에이전트 턴은 404(조회 조건에 agent·space·trusted 포함)', async () => {
    findTurn.mockResolvedValue(null)
    expect((await POST(req(requested()), ctx)).status).toBe(404)
    expect(findTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 't1',
          agentId: 'ag1',
          spaceId: 'sp1',
          executor: 'hermes',
          untrustedContext: false,
        }),
      })
    )
  })
  it('RUNNING 이 아니면 409', async () => {
    findTurn.mockResolvedValue(turnRow({ status: 'FAILED' }))
    expect((await POST(req(requested()), ctx)).status).toBe(409)
    expect(tx).not.toHaveBeenCalled()
  })
  it.each([
    ['request_id 없음', { key: undefined }],
    ['형식 틀린 key', { key: 'ABC' }],
    ['빈 command', { command: '' }],
    ['command 2,501자', { command: 'x'.repeat(2501) }],
  ])('%s → 400, 저장 안 함', async (_n, over) => {
    expect((await POST(req(requested(over)), ctx)).status).toBe(400)
    expect(tx).not.toHaveBeenCalled()
  })
  it('command 2,500자는 그대로 저장(자르지도 바꾸지도 않음), description 은 300자로 자름', async () => {
    const command = '`x` &<>'.padEnd(2500, 'y')
    const res = await POST(req(requested({ command, description: 'd'.repeat(500) })), ctx)
    expect(await res.json()).toEqual({ relay: true, decision: null })
    const data = updateMany.mock.calls[0][0].data.pendingApproval
    expect(data.command).toBe(command)
    expect(data.description).toHaveLength(300)
    expect(data.key).toBe(KEY)
  })
  it('같은 트랜잭션에서 Job stateVersion + 1 하고 카드를 1회 갱신한다', async () => {
    await POST(req(requested()), ctx)
    expect(tx).toHaveBeenCalledTimes(1)
    expect(exec).toHaveBeenCalledTimes(1)
    expect(String(exec.mock.calls[0][0].join(' '))).toContain('"stateVersion" + 1')
    await flush()
    expect(deliverJobCard).toHaveBeenCalledWith('job1', expect.anything())
  })
  it('카드 FAILED(Job 갱신 0행) → relay:false, 턴은 저장 안 함', async () => {
    exec.mockResolvedValue(0)
    const res = await POST(req(requested()), ctx)
    expect(await res.json()).toEqual({ relay: false })
    expect(updateMany).not.toHaveBeenCalled()
  })
  it('jobId 없음 → relay:false', async () => {
    findTurn.mockResolvedValue(turnRow({ jobId: null }))
    expect(await (await POST(req(requested()), ctx)).json()).toEqual({ relay: false })
    expect(tx).not.toHaveBeenCalled()
  })
  it('같은 key 재요청은 멱등(저장 안 함) + 기록된 결정을 돌려준다', async () => {
    findTurn.mockResolvedValue(
      turnRow({ pendingApproval: { key: KEY, command: 'c', description: 'd', decision: 'once' } })
    )
    const res = await POST(req(requested()), ctx)
    expect(await res.json()).toEqual({ relay: true, decision: 'once' })
    expect(tx).not.toHaveBeenCalled()
  })
  it('다른 key 는 덮어쓴다(결정은 새 객체라 지워짐)', async () => {
    findTurn.mockResolvedValue(
      turnRow({ pendingApproval: { key: KEY, command: 'c', description: 'd', decision: 'once' } })
    )
    const res = await POST(req(requested({ key: KEY2 })), ctx)
    expect(await res.json()).toEqual({ relay: true, decision: null })
    const data = updateMany.mock.calls[0][0].data.pendingApproval
    expect(data.key).toBe(KEY2)
    expect(data.decision).toBeUndefined()
  })
  it('저장 시점에 턴이 RUNNING 이 아니면 409(트랜잭션 롤백)', async () => {
    updateMany.mockResolvedValue({ count: 0 })
    expect((await POST(req(requested()), ctx)).status).toBe(409)
  })
})

describe('POST approval — resolved', () => {
  const resolved = (over: object = {}) => ({
    event: 'resolved',
    key: KEY,
    outcome: 'applied',
    ...over,
  })
  const cur = { key: KEY, command: 'c', description: 'd', decision: 'once' }
  it('종료된 턴이라도 같은 key 면 outcome 을 기록하고 stateVersion + 1', async () => {
    findTurn.mockResolvedValue(turnRow({ status: 'DONE', pendingApproval: cur }))
    const res = await POST(req(resolved()), ctx)
    expect(res.status).toBe(200)
    expect(exec).toHaveBeenCalledTimes(2)
    expect(String(exec.mock.calls[0][0].join(' '))).toContain("'outcome'")
    expect(String(exec.mock.calls[1][0].join(' '))).toContain('"stateVersion" + 1')
  })
  it.each(['applied', 'not_pending', 'expired', 'unknown'])('outcome %s 허용', async (o) => {
    findTurn.mockResolvedValue(turnRow({ pendingApproval: cur }))
    expect((await POST(req(resolved({ outcome: o })), ctx)).status).toBe(200)
  })
  it('모르는 outcome → 400', async () => {
    expect((await POST(req(resolved({ outcome: 'ok' })), ctx)).status).toBe(400)
  })
  it('다른 key·이미 outcome 있음 → 200 무시(멱등), 쓰기 없음', async () => {
    findTurn.mockResolvedValue(turnRow({ pendingApproval: { ...cur, key: KEY2 } }))
    expect(await (await POST(req(resolved()), ctx)).json()).toEqual({ ok: true, ignored: true })
    findTurn.mockResolvedValue(turnRow({ pendingApproval: { ...cur, outcome: 'applied' } }))
    expect((await POST(req(resolved()), ctx)).status).toBe(200)
    expect(tx).not.toHaveBeenCalled()
  })
  it('경합으로 조건부 UPDATE 가 0행이면 무시', async () => {
    findTurn.mockResolvedValue(turnRow({ pendingApproval: cur }))
    exec.mockResolvedValueOnce(0)
    expect(await (await POST(req(resolved()), ctx)).json()).toEqual({ ok: true, ignored: true })
  })
})

describe('GET turn — approval', () => {
  it('approval {key, decision} 을 함께 돌려준다(status 유지)', async () => {
    findTurn.mockResolvedValue({
      status: 'RUNNING',
      pendingApproval: { key: KEY, command: 'c', description: 'd', decision: 'deny' },
    })
    const res = await GET(req(), ctx)
    expect(await res.json()).toEqual({
      status: 'RUNNING',
      approval: { key: KEY, decision: 'deny' },
    })
  })
  it('승인 요청이 없으면 approval null', async () => {
    findTurn.mockResolvedValue({ status: 'RUNNING', pendingApproval: null })
    expect(await (await GET(req(), ctx)).json()).toEqual({ status: 'RUNNING', approval: null })
  })
})
