/** @jest-environment node */
// jobs tick 의 settle 단계 — 종료됐는데 미정산인 Job 을 오래된 순으로 정산, 호출 상태가 있으면 건너뛰고 복구 확정 뒤 정산.
import { prisma } from '@/lib/prisma'
import { currentYearMonth } from '@/lib/ai/credit'
import { settleJobs } from '../tick'
import { finishTurn, startTurn } from '@/lib/agent/turns/queue'
import { beginCall, commitResponse } from '@/lib/agent/billing/credit-ledger'
import { jobFixture, createJob } from './job-fixture'

const d = process.env.DATABASE_URL ? describe : describe.skip
const fx = jobFixture('g2')
const dl = () => ({ endsAt: Date.now() + 120_000 })
let prevReserve: string | undefined
let prevStep: string | undefined
let seq = 0
const newJob = () => createJob(fx.turnInput(`${200 + ++seq}.0`))
const done = async (j: { id: string }) => {
  await startTurn(j.id)
  await finishTurn(j.id, { ok: true, text: 'ok' }, 'r')
}
const row = (id: string) => prisma.agentJob.findUniqueOrThrow({ where: { id } })
const cell = async () => {
  const c = await prisma.workspaceAiCredit.findFirstOrThrow({
    where: { spaceId: fx.SPACE_ID, yearMonth: currentYearMonth() },
  })
  return {
    used: Number(c.agentCreditUsedMicroUsd),
    reserved: Number(c.agentCreditReservedMicroUsd),
  }
}

d('jobs tick settle 단계 (실 DB)', () => {
  beforeAll(async () => {
    prevReserve = process.env.AGENT_CREDIT_RESERVE_MICROUSD
    prevStep = process.env.AGENT_CREDIT_STEP_MICROUSD
    await fx.seed()
  })
  afterAll(async () => {
    for (const [k, v] of [
      ['AGENT_CREDIT_RESERVE_MICROUSD', prevReserve],
      ['AGENT_CREDIT_STEP_MICROUSD', prevStep],
    ] as const) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    await fx.teardown()
    await prisma.$disconnect()
  })
  beforeEach(() => {
    process.env.AGENT_CREDIT_RESERVE_MICROUSD = '10000'
    process.env.AGENT_CREDIT_STEP_MICROUSD = '3000'
  })
  afterEach(async () => {
    await prisma.agentCreditEntry.deleteMany({ where: { spaceId: fx.SPACE_ID } })
    await fx.cleanup()
    await prisma.workspaceAiCredit.deleteMany({ where: { spaceId: fx.SPACE_ID } })
  })

  it('종료된 미정산 Job 을 정산하고, 비종료 Job 은 건드리지 않는다', async () => {
    const a = await newJob()
    const b = await newJob()
    await done(a)
    await startTurn(b.id) // 진행 중
    const r = await settleJobs(dl(), 0)
    expect(r.processed).toBe(1)
    expect((await row(a.jobId)).creditSettledAt).not.toBeNull()
    expect((await row(b.jobId)).creditSettledAt).toBeNull()
    expect(await cell()).toEqual({ used: 0, reserved: 10000 }) // b 의 예약만 남는다
    expect((await settleJobs(dl(), 0)).processed).toBe(0) // 멱등
  })

  it('호출 상태가 남은 Job 은 건너뛰고, 유예(5분)를 넘기면 복구 확정(추정 커밋) 뒤 정산한다', async () => {
    const a = await newJob()
    await startTurn(a.id)
    await beginCall(a.jobId, a.id, 0, 1_000)
    await finishTurn(a.id, { ok: false, error: 'x' }, 'r')
    expect((await settleJobs(dl(), 0)).processed).toBe(0)
    expect((await row(a.jobId)).creditSettledAt).toBeNull()
    // deadlineAt 을 6분 전으로 돌려 유예를 넘긴 상태를 만든다
    await prisma.$executeRaw`UPDATE "AgentJob" SET "creditCall" = jsonb_set("creditCall", '{deadlineAt}', to_jsonb(${new Date(Date.now() - 6 * 60_000).toISOString()}::text)) WHERE id = ${a.jobId}`
    const r = await settleJobs(dl(), 0)
    expect(r.processed).toBe(1)
    const after = await row(a.jobId)
    expect(after.creditSettledAt).not.toBeNull()
    expect(Number(after.creditUsedMicroUsd)).toBe(3000) // ESTIMATE = STEP
    expect(await cell()).toEqual({ used: 3000, reserved: 0 })
  })

  it('finishedAt 오래된 순으로 처리한다', async () => {
    const a = await newJob()
    const b = await newJob()
    await done(b)
    await new Promise((r) => setTimeout(r, 10))
    await done(a)
    const order: string[] = []
    await settleJobs(dl(), 0, Infinity, { afterItem: () => order.push('x') })
    expect(order).toHaveLength(2)
    const sb = (await row(b.jobId)).creditSettledAt!
    const sa = (await row(a.jobId)).creditSettledAt!
    expect(sb.getTime()).toBeLessThanOrEqual(sa.getTime())
  })

  it('늦은 응답 커밋은 정산 뒤에도 used 에 반영된다(예약 0 이라 move 0)', async () => {
    const a = await newJob()
    await done(a)
    await settleJobs(dl(), 0)
    await commitResponse({
      jobId: a.jobId,
      turnId: a.id,
      index: 0,
      spaceId: fx.SPACE_ID,
      idempotencyKey: `turn:${a.id}:resp:0`,
      model: 'm',
      actor: { type: 'system', id: 'system' } as never,
      requesterUserId: fx.USER_ID,
      workId: 'w',
      inputTokens: 1,
      outputTokens: 1,
    })
    expect(await cell()).toEqual({ used: 0, reserved: 0 }) // 가격 없음 → 비용 0, 토큰만 기록
    expect(
      await prisma.agentCreditEntry.findUniqueOrThrow({
        where: { idempotencyKey: `turn:${a.id}:resp:0` },
      })
    ).toMatchObject({ priced: false, inputTokens: 1, outputTokens: 1 })
  })
})
