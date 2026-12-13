/** drainThread 공유 마감 — 인메모리 가짜 DB. */
import { RUNNING_TTL_MS } from '../queue'

const store: Array<{ id: string; executor: string; status: string; createdAt: number }> = []
const state = { loseClaim: false }
const find = (status: string) => store.find((t) => t.status === status) ?? null

jest.mock('@/lib/prisma', () => {
  const agentTurn = {
    findFirst: jest.fn(async ({ where }: { where: { status: string } }) => find(where.status)),
    findUnique: jest.fn(async ({ where }: { where: { id: string } }) => {
      const t = store.find((x) => x.id === where.id)
      return (
        t && {
          ...t,
          spaceId: 's',
          channelId: 'c',
          threadTs: 't',
          agentId: 'a',
          workId: 'w',
          requesterUserId: 'u',
          requesterSlackUserId: 'U',
          input: {},
          untrustedContext: false,
        }
      )
    }),
    findMany: jest.fn(async () => []),
    updateMany: jest.fn(async ({ where }: { where: { id?: string; status?: string } }) => {
      if (where.status !== 'QUEUED') return { count: 1 }
      if (state.loseClaim) return { count: 0 }
      store.find((x) => x.id === where.id)!.status = 'RUNNING'
      return { count: 1 }
    }),
  }
  const tx = {
    agentTurn,
    $executeRaw: jest.fn(async () => 0),
    agentTurnCredential: { updateMany: jest.fn() },
  }
  return { prisma: { agentTurn, $transaction: (cb: (t: unknown) => unknown) => cb(tx) } }
})
jest.mock('@/lib/agent/identity/turn-credential', () => ({
  issueTurnCredential: jest.fn(async () => ({
    credentialId: 'c',
    token: 'tok',
    expiresAt: new Date(),
  })),
  revokeTurnCredential: jest.fn(),
}))

import { issueTurnCredential } from '@/lib/agent/identity/turn-credential'
import { prisma } from '@/lib/prisma'
import { drainThread, startTurn } from '../queue'

const key = { spaceId: 's', channelId: 'c', threadTs: 't' }
const seed = (n: number) => {
  store.length = 0
  for (let i = 0; i < n; i++)
    store.push({ id: `t${i}`, executor: 'workdeck', status: 'QUEUED', createdAt: i })
}

describe('drainThread 공유 마감', () => {
  let now = 1_000_000
  beforeEach(() => {
    state.loseClaim = false
    jest
      .mocked(issueTurnCredential)
      .mockResolvedValue({ credentialId: 'c', token: 'tok', expiresAt: new Date() })
    now = 1_000_000
    jest.spyOn(Date, 'now').mockImplementation(() => now)
  })
  afterEach(() => jest.restoreAllMocks())

  it('남은 시간 <= 150s 면 시작하지 않는다', async () => {
    seed(1)
    const run = jest.fn(async () => {})
    await drainThread(key, { endsAt: now + RUNNING_TTL_MS.workdeck }, run)
    expect(run).not.toHaveBeenCalled()
  })

  it('느린 스레드 3개 — 시작 수 ≤ floor(예산/150s)', async () => {
    seed(3)
    const budget = 400_000 // floor(400/150)=2
    const run = jest.fn(async (t: { id: string }) => {
      now += 140_000
      store.find((x) => x.id === t.id)!.status = 'DONE'
    })
    await drainThread(key, { endsAt: now + budget }, run)
    expect(run.mock.calls.length).toBeLessThanOrEqual(Math.floor(budget / RUNNING_TTL_MS.workdeck))
    expect(run.mock.calls.length).toBeGreaterThan(0)
  })

  it('경계: 150_001ms 면 시작, 150_000ms 면 시작 안 함', async () => {
    seed(1)
    const run = jest.fn(async (t: { id: string }) => {
      store.find((x) => x.id === t.id)!.status = 'DONE'
    })
    await drainThread(key, { endsAt: now + RUNNING_TTL_MS.workdeck }, run)
    expect(run).not.toHaveBeenCalled()
    await drainThread(key, { endsAt: now + RUNNING_TTL_MS.workdeck + 1 }, run)
    expect(run).toHaveBeenCalledTimes(1)
  })
})

describe('startTurn 실패 경로', () => {
  beforeEach(() => {
    state.loseClaim = false
    jest.clearAllMocks()
  })

  it('QUEUED→RUNNING 조건부 전환을 잃으면(이미 FAILED) null, 덮어쓰지 않는다', async () => {
    seed(1)
    state.loseClaim = true
    expect(await startTurn('t0')).toBeNull()
    expect(store[0].status).toBe('QUEUED') // 가짜 DB 는 건드리지 않았다
  })

  it('자격 발급 실패 → null, 트랜잭션이 롤백돼 턴을 FAILED 로 바꾸지 않는다', async () => {
    seed(1)
    jest.spyOn(console, 'error').mockImplementation(() => {})
    jest.mocked(issueTurnCredential).mockRejectedValue(new Error('boom'))
    expect(await startTurn('t0')).toBeNull()
    const calls = jest
      .mocked(prisma.agentTurn.updateMany)
      .mock.calls.map((c) => c[0] as { data: Record<string, unknown> })
    expect(calls.find((c) => c.data.status === 'FAILED')).toBeUndefined()
  })

  it('자격 발급이 아닌 오류(예: 전환 쿼리 실패)는 삼키지 않고 던진다', async () => {
    seed(1)
    const err = jest.spyOn(console, 'error').mockImplementation(() => {})
    jest.mocked(issueTurnCredential).mockResolvedValue({
      credentialId: 'c',
      token: 'tok',
      expiresAt: new Date(),
    })
    jest.mocked(prisma.agentTurn.updateMany).mockRejectedValueOnce(new Error('P2028 timeout'))
    await expect(startTurn('t0')).rejects.toThrow('P2028 timeout')
    expect(err).not.toHaveBeenCalled()
  })

  it('자격 발급 실패는 Prisma code/meta.code/message 를 로그에 남기고 null', async () => {
    seed(1)
    const err = jest.spyOn(console, 'error').mockImplementation(() => {})
    jest
      .mocked(issueTurnCredential)
      .mockRejectedValue(Object.assign(new Error('fk'), { code: 'P2003', meta: { code: '23503' } }))
    expect(await startTurn('t0')).toBeNull()
    expect(err).toHaveBeenCalledTimes(1)
    expect(String(err.mock.calls[0][0])).toContain('P2003')
    expect(String(err.mock.calls[0][0])).toContain('23503')
    expect(String(err.mock.calls[0][1])).toContain('fk')
  })
})
