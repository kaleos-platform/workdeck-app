/**
 * finishTurn 의 onFinished(tx) — 대화 기록이 DONE 전이와 같은 트랜잭션에서 쓰인다. 실 DB.
 * 운영 풀(max=1)로 돌려, 트랜잭션 안 기록이 전역 prisma 를 기다려 교착하지 않는지도 함께 본다.
 */
process.env.PRISMA_POOL_MAX = '1'

import { prisma } from '@/lib/prisma'
import { appendConversation, loadConversation } from '@/lib/agent/llm/conversation'
import { drainThread, finishTurn, startTurn } from '@/lib/agent/turns/queue'
import { jobFixture, createJob } from './job-fixture'

const d = process.env.DATABASE_URL ? describe : describe.skip
const fx = jobFixture('fa')

const append = (threadTs: string, n: number) => (tx: Parameters<typeof appendConversation>[1]) =>
  appendConversation(
    {
      spaceId: fx.SPACE_ID,
      channelId: 'C1',
      threadTs,
      userText: `u${n}`,
      assistantText: `a${n}`,
      agentKey: fx.AGENT_ID,
    },
    tx
  )

d('finishTurn onFinished (실 DB, 풀 max=1)', () => {
  beforeAll(fx.seed)
  afterAll(async () => {
    await fx.teardown()
    await prisma.$disconnect()
  })
  afterEach(fx.cleanup)

  it('전이가 성공하면 같은 트랜잭션 클라이언트로 불리고, 대화가 DONE 과 함께 남는다', async () => {
    const { id } = await createJob(fx.turnInput('1.0'))
    await startTurn(id)
    let seenTx: unknown
    const ok = await finishTurn(id, { ok: true, text: 'a1' }, 'a1', async (tx) => {
      seenTx = tx
      expect(tx).not.toBe(prisma) // 전역 클라이언트가 아니라 트랜잭션 클라이언트
      await append('1.0', 1)(tx)
      // 같은 트랜잭션 안에서는 이미 DONE 전이가 보인다.
      expect((await tx.agentTurn.findUniqueOrThrow({ where: { id } })).status).toBe('DONE')
    })
    expect(ok).toBe(true)
    expect(seenTx).toBeDefined()
    expect((await prisma.agentTurn.findUniqueOrThrow({ where: { id } })).status).toBe('DONE')
    expect(await loadConversation(fx.SPACE_ID, 'C1', '1.0', fx.AGENT_ID)).toHaveLength(2)
  })

  it('전이가 실패한 턴(이미 닫힘)에서는 onFinished 를 부르지 않는다', async () => {
    const { id } = await createJob(fx.turnInput('2.0'))
    await startTurn(id)
    expect(await finishTurn(id, { ok: false, error: 'x' }, 'x')).toBe(true)
    const cb = jest.fn()
    expect(await finishTurn(id, { ok: true, text: 'late' }, 'late', cb)).toBe(false)
    expect(cb).not.toHaveBeenCalled()
    expect(await loadConversation(fx.SPACE_ID, 'C1', '2.0', fx.AGENT_ID)).toHaveLength(0)
  })

  it('onFinished 가 던지면 전이 전체가 롤백된다 — 턴·Job 은 RUNNING, 자격은 살아 있고, 대화도 없다', async () => {
    const { id, jobId } = await createJob(fx.turnInput('3.0'))
    await startTurn(id)
    await expect(
      finishTurn(id, { ok: true, text: 'a' }, 'a', async (tx) => {
        await append('3.0', 1)(tx) // 쓴 뒤 던져도 함께 롤백된다
        throw new Error('append failed')
      })
    ).rejects.toThrow('append failed')
    const turn = await prisma.agentTurn.findUniqueOrThrow({ where: { id } })
    expect(turn.status).toBe('RUNNING')
    expect(turn.replyStatus).not.toBe('PENDING')
    expect((await prisma.agentJob.findUniqueOrThrow({ where: { id: jobId } })).status).toBe(
      'RUNNING'
    )
    expect(
      (await prisma.agentTurnCredential.findUniqueOrThrow({ where: { turnId: id } })).revokedAt
    ).toBeNull()
    expect(await loadConversation(fx.SPACE_ID, 'C1', '3.0', fx.AGENT_ID)).toHaveLength(0)
  })

  it('같은 스레드의 연속 두 턴이 둘 다 끝나면 대화 4개가 모두 남는다(drain 두 개 동시)', async () => {
    for (let n = 0; n < 10; n++) {
      const ts = `4.${n}`
      const a = await createJob(fx.turnInput(ts))
      const b = await createJob(fx.turnInput(ts))
      const key = { spaceId: fx.SPACE_ID, channelId: 'C1', threadTs: ts }
      const deadline = { endsAt: Date.now() + 10 * 60_000 }
      const run = (t: { id: string }) =>
        finishTurn(t.id, { ok: true, text: 'x' }, 'x', append(ts, t.id === a.id ? 1 : 2)).then(
          () => undefined
        )
      // 두 워커가 같은 스레드를 동시에 드레인한다 — 두 번째 턴은 첫 턴이 커밋된 뒤에만 시작한다.
      await Promise.all([drainThread(key, deadline, run), drainThread(key, deadline, run)])
      expect((await prisma.agentTurn.findUniqueOrThrow({ where: { id: a.id } })).status).toBe(
        'DONE'
      )
      expect((await prisma.agentTurn.findUniqueOrThrow({ where: { id: b.id } })).status).toBe(
        'DONE'
      )
      const conv = await loadConversation(fx.SPACE_ID, 'C1', ts, fx.AGENT_ID)
      expect(conv.map((m) => m.content).sort()).toEqual(['a1', 'a2', 'u1', 'u2'])
    }
  })
})
