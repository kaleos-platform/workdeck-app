/**
 * finishTurn 대화 기록의 동시성 — 풀 max=4 로 돌려 두 연결이 실제로 경합한다(풀 1 이면 한 프로세스에서 직렬화돼 경쟁이 없다).
 */
process.env.PRISMA_POOL_MAX = '4'

import { prisma } from '@/lib/prisma'
import { appendConversation, loadConversation } from '@/lib/agent/llm/conversation'
import { drainThread, finishTurn, startTurn } from '@/lib/agent/turns/queue'
import { jobFixture, createJob } from './job-fixture'

const d = process.env.DATABASE_URL ? describe : describe.skip
const fx = jobFixture('fb')

const args = (threadTs: string, n: number) => ({
  spaceId: fx.SPACE_ID,
  channelId: 'C1',
  threadTs,
  userText: `u${n}`,
  assistantText: `a${n}`,
  agentKey: fx.AGENT_ID,
})

d('finishTurn 대화 기록 동시성 (실 DB, 풀 max=4)', () => {
  beforeAll(fx.seed)
  afterAll(async () => {
    await fx.teardown()
    await prisma.$disconnect()
  })
  afterEach(fx.cleanup)

  it('같은 스레드의 연속 두 턴이 둘 다 끝나면 대화 4개가 모두 남는다(drain 두 개 동시)', async () => {
    for (let n = 0; n < 10; n++) {
      const ts = `4.${n}`
      const a = await createJob(fx.turnInput(ts))
      const b = await createJob(fx.turnInput(ts))
      const key = { spaceId: fx.SPACE_ID, channelId: 'C1', threadTs: ts }
      const deadline = { endsAt: Date.now() + 10 * 60_000 }
      const run = (t: { id: string }) =>
        finishTurn(t.id, { ok: true, text: 'x' }, 'x', (tx) =>
          appendConversation(args(ts, t.id === a.id ? 1 : 2), tx)
        ).then(() => undefined)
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

  it('라우터(잠금 없음)의 첫 발화와 겹쳐도 기록이 실패하지 않고 두 기록이 모두 남는다', async () => {
    for (let n = 0; n < 10; n++) {
      const ts = `5.${n}`
      const { id } = await createJob(fx.turnInput(ts))
      await startTurn(id)
      let router!: Promise<void>
      const ok = await finishTurn(id, { ok: true, text: 'a' }, 'a', async (tx) => {
        // 내장 봇 라우터는 스레드 잠금 없이 같은 행의 첫 발화를 쓴다.
        router = appendConversation({ ...args(ts, 9), agentKey: undefined })
        await new Promise((r) => setTimeout(r, n * 5))
        await appendConversation(args(ts, 1), tx)
      })
      await router
      expect(ok).toBe(true)
      expect((await prisma.agentTurn.findUniqueOrThrow({ where: { id } })).status).toBe('DONE')
      expect(await loadConversation(fx.SPACE_ID, 'C1', ts, fx.AGENT_ID)).toHaveLength(2)
      expect(await loadConversation(fx.SPACE_ID, 'C1', ts)).toHaveLength(2)
    }
  })
})
