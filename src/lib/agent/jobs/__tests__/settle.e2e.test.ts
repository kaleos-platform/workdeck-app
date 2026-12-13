/** @jest-environment node */
// jobs tick 의 settle 단계 — 종료됐는데 미정산인 Job 을 오래된 순으로 정산, 호출 상태가 있으면 건너뛰고 복구 확정 뒤 정산.
import { prisma } from '@/lib/prisma'
import { currentYearMonth } from '@/lib/ai/credit'
import { runJobsTick, settleJobs } from '../tick'
import { finishTurn, startTurn } from '@/lib/agent/turns/queue'
import { beginCall, commitResponse, staleCallJobIds } from '@/lib/agent/billing/credit-ledger'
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
// prisma 는 지연 Proxy 라 spyOn 이 안 먹는다 — 실제 클라이언트를 잡는다.
const rawClient = () => (globalThis as unknown as { _prisma: typeof prisma })._prisma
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

  it('늦은 응답 커밋은 정산 뒤에도 원가만큼 used 에 반영된다(예약 0 이라 move 0)', async () => {
    const price = {
      model: 'late-priced',
      inputMicroUsdPerMTok: BigInt(1_000_000),
      outputMicroUsdPerMTok: BigInt(2_000_000),
    }
    await prisma.agentModelPrice.upsert({
      where: { model: price.model },
      create: price,
      update: price,
    })
    try {
      const a = await newJob()
      await done(a)
      await settleJobs(dl(), 0)
      await commitResponse({
        jobId: a.jobId,
        turnId: a.id,
        index: 0,
        spaceId: fx.SPACE_ID,
        idempotencyKey: `turn:${a.id}:resp:0`,
        model: price.model,
        actor: { type: 'system', id: 'system' } as never,
        requesterUserId: fx.USER_ID,
        workId: 'w',
        inputTokens: 10,
        outputTokens: 5,
      })
      const cost = 20 // 10*1 + 5*2 micro USD
      expect(await cell()).toEqual({ used: cost, reserved: 0 })
      const job = await row(a.jobId)
      expect([Number(job.creditUsedMicroUsd), Number(job.creditReservedMicroUsd)]).toEqual([
        cost,
        0,
      ]) // I4
      expect(
        await prisma.agentCreditEntry.findUniqueOrThrow({
          where: { idempotencyKey: `turn:${a.id}:resp:0` },
        })
      ).toMatchObject({
        priced: true,
        inputTokens: 10,
        outputTokens: 5,
        amountMicroUsd: BigInt(cost),
      })
    } finally {
      await prisma.agentModelPrice.deleteMany({ where: { model: price.model } })
    }
  })

  it('항목 하나가 던져도 격리한다 — jobId 로 로그하고 다음 Job 을 정산하며 tick 의 카드·재조정 단계가 이어진다', async () => {
    const a = await newJob()
    const b = await newJob()
    await done(b)
    await new Promise((r) => setTimeout(r, 10))
    await done(a) // finishedAt: b 가 먼저 → 독이 든 항목은 b
    await prisma.agentJob.updateMany({
      where: { spaceId: fx.SPACE_ID },
      data: { cardDirtyAt: null },
    })
    const err = jest.spyOn(console, 'error').mockImplementation(() => {})
    const tx = jest
      .spyOn(rawClient(), '$transaction')
      .mockImplementationOnce(() => Promise.reject(new Error('boom')))
    try {
      const out = await runJobsTick()
      expect(out.cards).toBeDefined()
      expect(out.reconcile).toBeDefined()
      expect(err).toHaveBeenCalledWith(
        expect.stringContaining(`jobId=${b.jobId}`),
        expect.any(Error)
      )
    } finally {
      tx.mockRestore()
      err.mockRestore()
    }
    expect((await row(b.jobId)).creditSettledAt).toBeNull()
    expect((await row(a.jobId)).creditSettledAt).not.toBeNull()
  })

  it('느린 복구 항목은 stopAt 을 넘겨 뒤 항목을 시작하지 않는다(남은 수로 보고)', async () => {
    const jobs = [await newJob(), await newJob(), await newJob()]
    for (const j of jobs) {
      await startTurn(j.id)
      await beginCall(j.jobId, j.id, 0, 1_000)
    }
    await prisma.$executeRaw`UPDATE "AgentJob" SET "creditCall" = jsonb_set("creditCall", '{deadlineAt}', to_jsonb(${new Date(Date.now() - 6 * 60_000).toISOString()}::text)) WHERE "spaceId" = ${fx.SPACE_ID}`
    const orig = rawClient().$transaction.bind(rawClient()) as (...a: unknown[]) => Promise<unknown>
    const tx = jest
      .spyOn(rawClient(), '$transaction')
      .mockImplementation(async (...a: unknown[]) => {
        await new Promise((r) => setTimeout(r, 200))
        return orig(...a)
      })
    try {
      const t0 = Date.now()
      const r = await settleJobs(dl(), 0, Date.now() + 100)
      expect(r.recovered).toBe(1)
      expect(r.remaining).toBeGreaterThanOrEqual(2)
      expect(Date.now() - t0).toBeLessThan(600)
    } finally {
      tx.mockRestore()
    }
  })

  it('복구 후보 조회는 유예 조건을 LIMIT 앞에서 건다 — 살아 있는 호출이 200개여도 오래된 stale 이 복구된다', async () => {
    const live = []
    for (let i = 0; i < 205; i++) live.push(await newJob())
    const lateStale = await newJob()
    await prisma.$executeRaw`UPDATE "AgentJob" SET "creditCall" = ${JSON.stringify({ index: 0, turnId: 't', deadlineAt: new Date(Date.now() + 60_000).toISOString() })}::jsonb WHERE "spaceId" = ${fx.SPACE_ID}`
    await prisma.$executeRaw`UPDATE "AgentJob" SET "creditCall" = jsonb_set("creditCall", '{deadlineAt}', to_jsonb(${new Date(Date.now() - 6 * 60_000).toISOString()}::text)) WHERE id = ${lateStale.jobId}`
    expect(live).toHaveLength(205)
    expect(await staleCallJobIds()).toEqual([lateStale.jobId])
  })
})
