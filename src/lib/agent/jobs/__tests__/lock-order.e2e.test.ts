/**
 * 잠금 순서 규약 — 같은 턴에 대해 작업 자격 바로 실행(autoGate)·cancelJob·finishTurn·reapExpired(expireOne)를
 * 동시에 돌려도 교착으로 실패하지 않고 직렬 순서 하나와 같은 결과로 끝난다. 실 DB.
 */
import { prisma } from '@/lib/prisma'
import { approveAndExecute } from '@/lib/agent/actions/execute'
import { cancelJob } from '../job'
import { finishTurn, startTurn } from '@/lib/agent/turns/queue'
import { jobFixture, createJob } from './job-fixture'

jest.mock('@/lib/billing/entitlement', () => ({ deckUnavailableReason: async () => null }))

// withTxRetry 호출마다 실제 시도 횟수를 기록한다(교착 재시도가 상한 3 을 넘지 않는지 본다).
const attemptsPerCall: number[] = []
jest.mock('@/lib/concurrency', () => {
  const actual = jest.requireActual('@/lib/concurrency')
  return {
    ...actual,
    withTxRetry: (fn: () => Promise<unknown>, opts?: { attempts?: number }) => {
      let n = 0
      const idx = attemptsPerCall.push(0) - 1
      return actual.withTxRetry(() => {
        attemptsPerCall[idx] = ++n
        return fn()
      }, opts)
    },
  }
})

const d = process.env.DATABASE_URL ? describe : describe.skip
const fx = jobFixture('l1')

d('잠금 순서 동시 실행 (실 DB)', () => {
  beforeAll(fx.seed)
  afterAll(async () => {
    await fx.teardown()
    await prisma.$disconnect()
  })
  afterEach(fx.cleanup)
  beforeEach(() => {
    attemptsPerCall.length = 0
  })

  it('autoGate · cancelJob · finishTurn · reapExpired 를 30회 동시에 — 예외 없이 직렬 결과와 같다', async () => {
    const outcomes = { executed: 0, pending: 0 }
    for (let n = 0; n < 30; n++) {
      const { id, jobId } = await createJob(fx.turnInput(`${n + 1}.0`))
      const started = await startTurn(id)
      expect(started).not.toBeNull()
      const { postingId, actionId } = await fx.makeDraftAction(
        started!.credentialId,
        started!.workId,
        `새 제목 ${n}`
      )
      // expireOne 이 잡을 수 있게 기한을 과거로 맞춘다.
      await prisma.agentTurn.update({
        where: { id },
        data: { deadlineAt: new Date(Date.now() - 1) },
      })

      const results = await Promise.allSettled([
        approveAndExecute(actionId, fx.USER_ID, {
          autoGate: {
            kind: 'agent',
            agentId: fx.AGENT_ID,
            tokenId: `turn:${started!.credentialId}`,
            requiredScope: 'hiring:write',
          },
        }),
        cancelJob(jobId, fx.USER_ID),
        finishTurn(id, { ok: true, text: 'x' }, 'x'),
        fx.reapThread(`${n + 1}.0`),
      ])
      for (const r of results) {
        if (r.status === 'rejected') throw r.reason
      }

      const action = await prisma.agentPendingAction.findUniqueOrThrow({ where: { id: actionId } })
      const posting = await prisma.hiringPosting.findUniqueOrThrow({ where: { id: postingId } })
      const job = await prisma.agentJob.findUniqueOrThrow({ where: { id: jobId } })
      const turn = await prisma.agentTurn.findUniqueOrThrow({ where: { id } })
      expect(['DONE', 'FAILED', 'CANCELED']).toContain(job.status)
      expect(['DONE', 'FAILED']).toContain(turn.status)
      const cred = await prisma.agentTurnCredential.findUniqueOrThrow({ where: { turnId: id } })
      expect(cred.revokedAt).toBeInstanceOf(Date)
      // 쓰기는 EXECUTED 일 때만 반영되고, 아니면 PENDING·원래 제목 그대로다(반쯤 적용된 상태 없음).
      if (action.status === 'EXECUTED') {
        expect(posting.title).toBe(`새 제목 ${n}`)
        outcomes.executed++
      } else {
        expect(action.status).toBe('PENDING')
        expect(posting.title).toBe('원래 제목')
        outcomes.pending++
      }
      await fx.cleanup()
    }
    expect(outcomes.executed + outcomes.pending).toBe(30)
    expect(attemptsPerCall.length).toBeGreaterThan(0)
    expect(Math.max(...attemptsPerCall)).toBeLessThanOrEqual(3)
  })

  it('같은 스레드: QUEUED 형제의 claim 과 기한 지난 RUNNING 형제의 finish 를 동시에 — 교착 없이 직렬 결과', async () => {
    for (let n = 0; n < 20; n++) {
      const ts = `${700 + n}.0`
      const a = await createJob(fx.turnInput(ts))
      expect(await startTurn(a.id)).not.toBeNull()
      await prisma.agentTurn.update({
        where: { id: a.id },
        data: { deadlineAt: new Date(Date.now() - 1) },
      })
      const b = await createJob(fx.turnInput(ts))
      const [started, finished] = await Promise.all([
        startTurn(b.id),
        finishTurn(a.id, { ok: true, text: 'x' }, 'x'),
      ])
      // finish 가 먼저면 A DONE, claim 이 기한 정리를 먼저 하면 A FAILED — 어느 쪽이든 B 는 시작된다.
      expect(started?.id).toBe(b.id)
      const jobA = await prisma.agentJob.findUniqueOrThrow({ where: { id: a.jobId } })
      expect(jobA.status).toBe(finished ? 'DONE' : 'FAILED')
      expect((await prisma.agentJob.findUniqueOrThrow({ where: { id: b.jobId } })).status).toBe(
        'RUNNING'
      )
      await fx.cleanup()
    }
    expect(Math.max(...attemptsPerCall)).toBeLessThanOrEqual(3)
  })

  it('직렬: Job 진행 중이면 바로 실행되고, Job 이 CANCELED(자격·턴은 살아 있음)이면 BLOCKED·PENDING', async () => {
    const gate = (credentialId: string, actionId: string) =>
      approveAndExecute(actionId, fx.USER_ID, {
        autoGate: {
          kind: 'agent',
          agentId: fx.AGENT_ID,
          tokenId: `turn:${credentialId}`,
          requiredScope: 'hiring:write',
        },
      })
    const a = await createJob(fx.turnInput('900.0'))
    const sa = (await startTurn(a.id))!
    const da = await fx.makeDraftAction(sa.credentialId, sa.workId, '실행됨')
    expect(await gate(sa.credentialId, da.actionId)).toMatchObject({ ok: true, status: 'EXECUTED' })
    expect(
      (await prisma.hiringPosting.findUniqueOrThrow({ where: { id: da.postingId } })).title
    ).toBe('실행됨')

    const b = await createJob(fx.turnInput('901.0'))
    const sb = (await startTurn(b.id))!
    const db = await fx.makeDraftAction(sb.credentialId, sb.workId, '막혀야 함')
    // Job 만 취소로 바꾼다(턴·자격은 그대로) — autoGate 의 Job 확인만 따로 본다.
    await prisma.agentJob.update({ where: { id: b.jobId }, data: { status: 'CANCELED' } })
    expect(await gate(sb.credentialId, db.actionId)).toMatchObject({ ok: false, status: 'BLOCKED' })
    expect(
      (await prisma.agentPendingAction.findUniqueOrThrow({ where: { id: db.actionId } })).status
    ).toBe('PENDING')
    expect(
      (await prisma.hiringPosting.findUniqueOrThrow({ where: { id: db.postingId } })).title
    ).toBe('원래 제목')
  })
})
