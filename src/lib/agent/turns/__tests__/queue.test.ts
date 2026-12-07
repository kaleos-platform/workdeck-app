/** drainThread 공유 마감 — 인메모리 가짜 DB. */
import { RUNNING_TTL_MS } from '../queue'

const store: Array<{ id: string; executor: string; status: string; createdAt: number }> = []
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
    update: jest.fn(async ({ where }: { where: { id: string } }) => {
      store.find((x) => x.id === where.id)!.status = 'RUNNING'
    }),
    updateMany: jest.fn(async () => ({ count: 1 })),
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

import { drainThread } from '../queue'

const key = { spaceId: 's', channelId: 'c', threadTs: 't' }
const seed = (n: number) => {
  store.length = 0
  for (let i = 0; i < n; i++)
    store.push({ id: `t${i}`, executor: 'workdeck', status: 'QUEUED', createdAt: i })
}

describe('drainThread 공유 마감', () => {
  let now = 1_000_000
  beforeEach(() => {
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
})
