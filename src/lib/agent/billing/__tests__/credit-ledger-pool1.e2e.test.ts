/**
 * 운영 풀(max=1)에서 크레딧 원장 트랜잭션 경로가 교착하지 않는지 — 실 DB e2e.
 * 트랜잭션이 커넥션을 쥔 채 전역 prisma 쿼리를 기다리면 즉시 교착한다. 풀 크기는 prisma 첫 접근 전에 고정한다.
 */
process.env.PRISMA_POOL_MAX = '1'

import { prisma } from '@/lib/prisma'
import { finishTurn, startTurn } from '@/lib/agent/turns/queue'
import { settleJobs } from '@/lib/agent/jobs/tick'
import { jobFixture, createJob } from '@/lib/agent/jobs/__tests__/job-fixture'
import {
  AgentCreditExceededError,
  beginCall,
  commitResponse,
  endCall,
  ensureHeadroom,
  recoverStaleCall,
  settleJob,
} from '../credit-ledger'

const d = process.env.DATABASE_URL ? describe : describe.skip
const fx = jobFixture('g3')
const MODEL = 'claude-opus-4-8'
const PRICE = {
  model: MODEL,
  inputMicroUsdPerMTok: BigInt(1_000_000),
  outputMicroUsdPerMTok: BigInt(1_000_000),
}
const KEYS = [
  'AGENT_CREDIT_ENFORCE',
  'AGENT_CREDIT_RESERVE_MICROUSD',
  'AGENT_CREDIT_STEP_MICROUSD',
  'AGENT_CREDIT_MONTHLY_QUOTA_MICROUSD',
] as const
const saved: Record<string, string | undefined> = {}
const commit = (j: { jobId: string; id: string }, index: number, inTok: number) =>
  commitResponse({
    jobId: j.jobId,
    turnId: j.id,
    index,
    spaceId: fx.SPACE_ID,
    idempotencyKey: `turn:${j.id}:resp:${index}`,
    model: MODEL,
    actor: { type: 'system', id: 'system' } as never,
    requesterUserId: fx.USER_ID,
    workId: `work-${j.id}`,
    inputTokens: inTok,
    outputTokens: 0,
  })

d('풀 max=1 에서 크레딧 원장 교착 없음 (실 DB)', () => {
  beforeAll(async () => {
    for (const k of KEYS) saved[k] = process.env[k]
    await fx.seed()
    await prisma.agentModelPrice.upsert({ where: { model: MODEL }, create: PRICE, update: PRICE })
  })
  afterAll(async () => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    await prisma.agentModelPrice.deleteMany({ where: { model: MODEL } })
    await prisma.agentCreditEntry.deleteMany({ where: { spaceId: fx.SPACE_ID } })
    await prisma.usageEvent.deleteMany({ where: { spaceId: fx.SPACE_ID } })
    await fx.cleanup()
    await prisma.workspaceAiCredit.deleteMany({ where: { spaceId: fx.SPACE_ID } })
    await fx.teardown()
    await prisma.$disconnect()
  })

  it('예약(생성) → ensureHeadroom → beginCall → commit → endCall → 정산 → 복구 확정 → tick 정산', async () => {
    for (const k of KEYS) delete process.env[k]
    Object.assign(process.env, {
      AGENT_CREDIT_RESERVE_MICROUSD: '10000',
      AGENT_CREDIT_STEP_MICROUSD: '3000',
    })
    const j = await createJob(fx.turnInput('1.0'))
    await startTurn(j.id)
    expect(await ensureHeadroom(j.jobId, 0)).toBe('continue')
    expect(await beginCall(j.jobId, j.id, 0, 60_000)).toBe('continue')
    await commit(j, 0, 9000) // 남은 예약 1000 < STEP
    expect(await ensureHeadroom(j.jobId, 1)).toBe('continue')
    expect(await beginCall(j.jobId, j.id, 1, 60_000)).toBe('continue')
    await endCall(j.jobId, 1)
    expect(await beginCall(j.jobId, j.id, 2, 1_000)).toBe('continue')
    expect(await recoverStaleCall(j.jobId, new Date(Date.now() + 6 * 60_000))).toBe(true)
    await finishTurn(j.id, { ok: true, text: 'ok' }, 'r')
    expect(await settleJob(j.jobId)).toBe(true)
    const row = await prisma.agentJob.findUniqueOrThrow({ where: { id: j.jobId } })
    expect(Number(row.creditReservedMicroUsd)).toBe(0)
    expect(Number(row.creditUsedMicroUsd)).toBe(9000 + 3000)

    // 두 번째 Job: tick 정산 단계
    const k = await createJob(fx.turnInput('2.0'))
    await startTurn(k.id)
    await finishTurn(k.id, { ok: true, text: 'ok' }, 'r')
    expect((await settleJobs({ endsAt: Date.now() + 60_000 }, 0)).processed).toBe(1)
  })

  it('강제 모드 예약 거부도 풀 1개에서 롤백되고 다음 쿼리가 막히지 않는다', async () => {
    for (const k of KEYS) delete process.env[k]
    Object.assign(process.env, {
      AGENT_CREDIT_ENFORCE: '1',
      AGENT_CREDIT_RESERVE_MICROUSD: '10',
      AGENT_CREDIT_MONTHLY_QUOTA_MICROUSD: '5',
    })
    await expect(createJob(fx.turnInput('3.0'))).rejects.toBeInstanceOf(AgentCreditExceededError)
    expect(await prisma.agentJob.count({ where: { spaceId: fx.SPACE_ID, threadTs: '3.0' } })).toBe(
      0
    )
  })
})
