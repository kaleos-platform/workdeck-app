/** AgentTurn 큐·스레드 직렬화 e2e — 실 DB, 실제 동시 실행. */
import { prisma } from '@/lib/prisma'
import { releaseLane } from '../lane'
import { issueTurnCredential } from '@/lib/agent/identity/turn-credential'
import {
  TURN_TIMEOUT_NOTICE,
  claimHermesTurn,
  createTurn,
  finishTurn,
  reapExpired,
  stalledThreads,
  startTurn,
} from '../queue'

// 자격 발급 실패를 주입하기 위해 기본은 원본을 그대로 부르는 래퍼로 바꾼다.
jest.mock('@/lib/agent/identity/turn-credential', () => {
  const actual = jest.requireActual('@/lib/agent/identity/turn-credential')
  return { ...actual, issueTurnCredential: jest.fn(actual.issueTurnCredential) }
})

const RUN = Boolean(process.env.DATABASE_URL)
const d = RUN ? describe : describe.skip

const SPACE_ID = 'e2e00000-0000-4000-8000-0000000000d1'
const USER_ID = 'e2e00000-0000-4000-8000-0000000000d2'
const AGENT_ID = 'e2equeueagent0000000d1'
const HERMES_ID = 'e2equeueagent0000000d2'
const TOKEN_ID = 'e2equeuetoken000000d1'
const input = { text: 'hi', history: [], historySource: 'none' as const, files: [], notes: [] }

d('AgentTurn 큐 (실 DB)', () => {
  let seq = 0
  const mk = async (
    threadTs: string,
    agentId = AGENT_ID,
    executor: 'workdeck' | 'hermes' = 'workdeck'
  ) => {
    const n = ++seq
    return (
      await createTurn({
        spaceId: SPACE_ID,
        agentId,
        executor,
        channelId: 'C1',
        threadTs,
        messageTs: `${threadTs}.${String(n).padStart(6, '0')}`,
        requesterUserId: USER_ID,
        requesterSlackUserId: 'U1',
        input,
        untrustedContext: false,
      })
    ).id
  }
  const cleanup = async () => {
    await prisma.agentTurn.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.spaceAgent.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.spaceMember.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.space.deleteMany({ where: { id: SPACE_ID } })
    await prisma.user.deleteMany({ where: { id: USER_ID } })
  }

  beforeAll(async () => {
    await cleanup()
    await prisma.user.create({
      data: { id: USER_ID, email: 'e2e-queue@throwaway.test', name: 'Q' },
    })
    await prisma.space.create({ data: { id: SPACE_ID, name: 'E2E Queue', type: 'PERSONAL' } })
    for (const id of [AGENT_ID, HERMES_ID])
      await prisma.spaceAgent.create({
        data: {
          id,
          spaceId: SPACE_ID,
          name: id,
          kind: 'agent',
          scopes: [],
          executor: id === HERMES_ID ? 'hermes' : 'workdeck',
        },
      })
    await prisma.workerToken.create({
      data: {
        id: TOKEN_ID,
        spaceId: SPACE_ID,
        name: 'queue-e2e',
        tokenHash: 'e2e-queue-hash-d1',
        agentId: HERMES_ID,
        expiresAt: new Date(Date.now() + 24 * 3600_000),
      },
    })
  })
  afterAll(async () => {
    await cleanup()
    await prisma.$disconnect()
  })
  afterEach(async () => {
    await prisma.agentTurn.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.agentExecutorLane.deleteMany({ where: { agentId: HERMES_ID } })
  })

  it('자격 발급 실패 → 트랜잭션 롤백, 턴은 QUEUED 그대로·자격 없음', async () => {
    const id = await mk('7.0')
    jest.spyOn(console, 'error').mockImplementation(() => {})
    jest.mocked(issueTurnCredential).mockRejectedValueOnce(new Error('boom'))
    expect(await startTurn(id)).toBeNull()
    expect(await prisma.agentTurn.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: 'QUEUED',
      startedAt: null,
    })
    expect(await prisma.agentTurnCredential.findUnique({ where: { turnId: id } })).toBeNull()
    // 다음 시도는 정상 시작
    expect(await startTurn(id)).not.toBeNull()
  })

  it('Job 없는 턴은 claim/finish 가 Job 을 건드리지 않는다(jobId null)', async () => {
    const id = await mk('8.0')
    const t = await startTurn(id)
    expect(t?.jobId).toBeNull()
    expect(await finishTurn(id, { ok: true, text: 'x' }, 'x')).toBe(true)
  })

  it('같은 스레드 두 작업 동시 startTurn → RUNNING 하나, 오래된 것 먼저', async () => {
    const a = await mk('1.0')
    const b = await mk('1.0')
    const [rb, ra] = await Promise.all([startTurn(b), startTurn(a)])
    expect(rb).toBeNull()
    expect(ra?.id).toBe(a)
    expect(await prisma.agentTurn.count({ where: { spaceId: SPACE_ID, status: 'RUNNING' } })).toBe(
      1
    )
  })

  it('같은 맨 앞 작업을 동시에 두 번 startTurn → 하나만 RUNNING', async () => {
    const a = await mk('1.5')
    const rs = await Promise.all([startTurn(a), startTurn(a)])
    expect(rs.filter(Boolean)).toHaveLength(1)
    expect(await prisma.agentTurn.count({ where: { spaceId: SPACE_ID, status: 'RUNNING' } })).toBe(
      1
    )
    expect(await prisma.agentTurnCredential.count({ where: { turnId: a } })).toBe(1)
  })

  it('이미 FAILED 로 정리된 작업은 claim 해도 null 이고 행이 그대로', async () => {
    const a = await mk('1.6')
    await prisma.agentTurn.update({
      where: { id: a },
      data: { status: 'FAILED', replyStatus: 'PENDING', replyText: TURN_TIMEOUT_NOTICE },
    })
    expect(await startTurn(a)).toBeNull()
    const row = await prisma.agentTurn.findUniqueOrThrow({ where: { id: a } })
    expect([row.status, row.startedAt]).toEqual(['FAILED', null])
  })

  it('createTurn 같은 messageTs → created:false', async () => {
    const base = {
      spaceId: SPACE_ID,
      agentId: AGENT_ID,
      executor: 'workdeck' as const,
      channelId: 'C1',
      threadTs: '2.0',
      messageTs: '2.0',
      requesterUserId: USER_ID,
      requesterSlackUserId: 'U1',
      input,
      untrustedContext: false,
    }
    const first = await createTurn(base)
    const second = await createTurn(base)
    expect(first.created).toBe(true)
    expect(second).toEqual({ id: first.id, created: false })
  })

  it('기한 지난 RUNNING 은 다음 startTurn 에서 FAILED+PENDING 후 다음 작업 시작', async () => {
    const a = await mk('3.0')
    const b = await mk('3.0')
    const sa = await startTurn(a)
    expect(sa).not.toBeNull()
    await prisma.agentTurn.update({
      where: { id: a },
      data: { deadlineAt: new Date(Date.now() - 1000) },
    })
    const sb = await startTurn(b)
    expect(sb?.id).toBe(b)
    const old = await prisma.agentTurn.findUniqueOrThrow({ where: { id: a } })
    expect([old.status, old.replyStatus, old.replyText]).toEqual([
      'FAILED',
      'PENDING',
      TURN_TIMEOUT_NOTICE,
    ])
    const cred = await prisma.agentTurnCredential.findUniqueOrThrow({ where: { turnId: a } })
    expect(cred.revokedAt).not.toBeNull()
  })

  it('두 연결기 동시 claimHermesTurn → 같은 스레드 작업을 둘 다 가져가지 않음', async () => {
    await mk('4.0', HERMES_ID, 'hermes')
    await mk('4.0', HERMES_ID, 'hermes')
    const rs = await Promise.all([
      claimHermesTurn(HERMES_ID, 'w1', TOKEN_ID),
      claimHermesTurn(HERMES_ID, 'w2', TOKEN_ID),
    ])
    expect(rs.filter(Boolean)).toHaveLength(1)
    expect(await prisma.agentTurn.count({ where: { spaceId: SPACE_ID, status: 'RUNNING' } })).toBe(
      1
    )
    // 칸은 인스턴스당 run 하나 — 다른 스레드 작업도 종료 확인(run-ended) 전에는 못 가져간다
    await mk('5.0', HERMES_ID, 'hermes')
    expect(await claimHermesTurn(HERMES_ID, 'w3', TOKEN_ID)).toBeNull()
    const busy = rs.find(Boolean)!
    await releaseLane(HERMES_ID, busy.id, false)
    expect(await claimHermesTurn(HERMES_ID, 'w3', TOKEN_ID)).not.toBeNull()
  })

  it('스레드 A RUNNING 1 + QUEUED 21 이어도 스레드 B 작업을 가져간다', async () => {
    const a1 = await mk('9.1', HERMES_ID, 'hermes')
    await startTurn(a1)
    for (let i = 0; i < 21; i++) await mk('9.1', HERMES_ID, 'hermes')
    const b = await mk('9.2', HERMES_ID, 'hermes')
    expect((await claimHermesTurn(HERMES_ID, 'w', TOKEN_ID))?.id).toBe(b)
  })

  it('claim 은 같은 스레드 맨 앞이 동시에 오면 하나만 성공(동시 3개)', async () => {
    await mk('9.3', HERMES_ID, 'hermes')
    const rs = await Promise.all(
      [1, 2, 3].map((n) => claimHermesTurn(HERMES_ID, `w${n}`, TOKEN_ID))
    )
    expect(rs.filter(Boolean)).toHaveLength(1)
  })

  it('finishTurn 두 번째 → false, 자격 revokedAt 설정', async () => {
    const a = await mk('6.0')
    await startTurn(a)
    expect(await finishTurn(a, { ok: true, text: 'ok' }, 'ok')).toBe(true)
    expect(await finishTurn(a, { ok: true, text: 'again' }, 'again')).toBe(false)
    const row = await prisma.agentTurn.findUniqueOrThrow({
      where: { id: a },
      include: { credential: true },
    })
    expect([row.status, row.replyStatus, row.resultText]).toEqual(['DONE', 'PENDING', 'ok'])
    expect(row.credential?.revokedAt).not.toBeNull()
  })

  it('reapExpired: 기한 지난 작업 FAILED+PENDING 반환', async () => {
    const a = await mk('7.0')
    await prisma.agentTurn.update({
      where: { id: a },
      data: { deadlineAt: new Date(Date.now() - 1000) },
    })
    const r = await reapExpired({ endsAt: Date.now() + 60_000 })
    expect(r.map((x) => x.id)).toEqual([a])
    expect(r[0].replyText).toBe(TURN_TIMEOUT_NOTICE)
  })

  it('stalledThreads: oldestQueuedAt 오름차순, RUNNING 스레드·hermes 제외', async () => {
    await mk('8.1')
    await new Promise((r) => setTimeout(r, 15))
    await mk('8.2')
    const busy = await mk('8.3')
    await startTurn(busy)
    await mk('8.4', HERMES_ID, 'hermes')
    const s = await stalledThreads()
    expect(s.map((x) => x.threadTs)).toEqual(['8.1', '8.2'])
    expect(s[0].oldestQueuedAt.getTime()).toBeLessThanOrEqual(s[1].oldestQueuedAt.getTime())
  })
})
