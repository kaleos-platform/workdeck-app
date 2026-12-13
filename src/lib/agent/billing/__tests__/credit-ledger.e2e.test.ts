/** @jest-environment node */
// 크레딧 원장 실 DB e2e — 예약·커밋·정산, 월 경계, 동시성, 취소·커밋 지연·복구 확정, 전환 경로.
import { prisma } from '@/lib/prisma'
import { currentYearMonth } from '@/lib/ai/credit'
import { cancelJob } from '@/lib/agent/jobs/job'
import { finishTurn, startTurn } from '@/lib/agent/turns/queue'
import { jobFixture, createJob } from '@/lib/agent/jobs/__tests__/job-fixture'
import {
  AgentCreditExceededError,
  beginCall,
  commitResponse,
  endCall,
  recoverStaleCall,
  recoverStaleCalls,
  settleJob,
} from '../credit-ledger'

const d = process.env.DATABASE_URL ? describe : describe.skip
const fx = jobFixture('g1')
const MODEL = 'claude-opus-4-8' // SpaceAgent.model 이 null 이면 이 기본 모델로 가격을 찾는다
// 입력 1토큰 = 1 micro USD, 출력 1토큰 = 2 micro USD
const PRICE = {
  model: MODEL,
  inputMicroUsdPerMTok: BigInt(1_000_000),
  outputMicroUsdPerMTok: BigInt(2_000_000),
}
const ENV_KEYS = [
  'AGENT_CREDIT_ENFORCE',
  'AGENT_CREDIT_RESERVE_MICROUSD',
  'AGENT_CREDIT_STEP_MICROUSD',
  'AGENT_CREDIT_MONTHLY_QUOTA_MICROUSD',
] as const
const saved: Record<string, string | undefined> = {}
const setEnv = (e: Partial<Record<(typeof ENV_KEYS)[number], string>>) => {
  for (const k of ENV_KEYS) delete process.env[k]
  Object.assign(process.env, e)
}
const N = (v: bigint | number) => Number(v)

const cell = async (ym = currentYearMonth()) => {
  const c = await prisma.workspaceAiCredit.findUnique({
    where: { spaceId_yearMonth: { spaceId: fx.SPACE_ID, yearMonth: ym } },
  })
  return {
    used: N(c?.agentCreditUsedMicroUsd ?? 0),
    reserved: N(c?.agentCreditReservedMicroUsd ?? 0),
  }
}
const jobRow = (id: string) => prisma.agentJob.findUniqueOrThrow({ where: { id } })
/** I4: 칸이 이 Space 의 모든 Job 합과 같다(한 달 안). */
const expectI4 = async () => {
  const jobs = await prisma.agentJob.findMany({ where: { spaceId: fx.SPACE_ID } })
  const c = await cell()
  expect(c.used).toBe(jobs.reduce((s, j) => s + N(j.creditUsedMicroUsd), 0))
  expect(c.reserved).toBe(jobs.reduce((s, j) => s + N(j.creditReservedMicroUsd), 0))
}

let seq = 0
/** 응답 하나(입력 tokens 만 → 비용 = tokens micro). */
const commit = (j: { jobId: string; id: string }, index: number, inTok: number, outTok = 0) =>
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
    outputTokens: outTok,
  })
const newJob = () => createJob(fx.turnInput(`${100 + ++seq}.0`))
/** 턴을 RUNNING → 종료시켜 Job 을 종료 상태로 만든다. */
const finish = async (j: { id: string }, ok = true) => {
  await startTurn(j.id)
  await finishTurn(j.id, ok ? { ok: true, text: 'ok' } : { ok: false, error: 'x' }, 'r')
}

d('크레딧 원장 (실 DB)', () => {
  beforeAll(async () => {
    for (const k of ENV_KEYS) saved[k] = process.env[k]
    await fx.seed()
  })
  afterAll(async () => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    await prisma.agentModelPrice.deleteMany({ where: { model: MODEL } })
    await fx.teardown()
    await prisma.$disconnect()
  })
  beforeEach(async () => {
    setEnv({ AGENT_CREDIT_RESERVE_MICROUSD: '10000', AGENT_CREDIT_STEP_MICROUSD: '3000' })
    await prisma.agentModelPrice.upsert({ where: { model: MODEL }, create: PRICE, update: PRICE })
  })
  afterEach(async () => {
    jest.useRealTimers()
    await prisma.agentCreditEntry.deleteMany({ where: { spaceId: fx.SPACE_ID } })
    await prisma.usageEvent.deleteMany({ where: { spaceId: fx.SPACE_ID } })
    await fx.cleanup()
    await prisma.workspaceAiCredit.deleteMany({ where: { spaceId: fx.SPACE_ID } })
    await prisma.agentModelPrice.upsert({ where: { model: MODEL }, create: PRICE, update: PRICE })
  })

  it('예약 → 응답 3개 커밋 → 정산: used = 원가 합, reserved 0, 각 시점 I4', async () => {
    const j = await newJob()
    expect(await cell()).toEqual({ used: 0, reserved: 10000 })
    await expectI4()
    await commit(j, 0, 1000)
    expect(await cell()).toEqual({ used: 1000, reserved: 9000 })
    await commit(j, 1, 1500, 250) // 1500 + 500
    await commit(j, 2, 500)
    expect(await cell()).toEqual({ used: 3500, reserved: 6500 })
    await expectI4()
    await finish(j)
    expect(await settleJob(j.jobId)).toBe(true)
    expect(await cell()).toEqual({ used: 3500, reserved: 0 })
    await expectI4()
    const row = await jobRow(j.jobId)
    expect(row.creditSettledAt).not.toBeNull()
    expect(N(row.creditReservedMicroUsd)).toBe(0)
    const kinds = await prisma.agentCreditEntry.groupBy({
      by: ['kind'],
      where: { jobId: j.jobId },
      _count: true,
    })
    expect(Object.fromEntries(kinds.map((k) => [k.kind, k._count]))).toEqual({
      RESERVE: 1,
      COMMIT: 3,
      RELEASE: 1,
    })
    // 원장 COMMIT 토큰 합 = UsageEvent 토큰 합, 이 턴의 UsageEvent 는 모두 멱등 키가 있다
    const led = await prisma.agentCreditEntry.aggregate({
      where: { jobId: j.jobId, kind: 'COMMIT' },
      _sum: { inputTokens: true, outputTokens: true },
    })
    const ue = await prisma.usageEvent.findMany({ where: { workId: `work-${j.id}` } })
    expect(ue).toHaveLength(3)
    expect(ue.every((u) => u.idempotencyKey?.startsWith(`turn:${j.id}:resp:`))).toBe(true)
    expect(ue.reduce((s, u) => s + u.inputTokens, 0)).toBe(led._sum.inputTokens)
    expect(ue.reduce((s, u) => s + u.outputTokens, 0)).toBe(led._sum.outputTokens)
  })

  it('같은 키 재호출은 커밋·정산 각각 반영되지 않는다', async () => {
    const j = await newJob()
    await commit(j, 0, 1000)
    await commit(j, 0, 1000)
    expect(await cell()).toEqual({ used: 1000, reserved: 9000 })
    expect(await prisma.usageEvent.count({ where: { workId: `work-${j.id}` } })).toBe(1)
    await finish(j)
    expect(await settleJob(j.jobId)).toBe(true)
    expect(await settleJob(j.jobId)).toBe(false)
    expect(await cell()).toEqual({ used: 1000, reserved: 0 })
  })

  it('월 경계: 말일 예약, 다음 달 커밋·정산 → 모두 예약 월 칸에 반영, 새 달 칸은 0', async () => {
    jest.useFakeTimers({
      now: new Date('2026-11-30T23:59:50Z'),
      doNotFake: [
        'nextTick',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
        'hrtime',
        'performance',
        'queueMicrotask',
      ],
    })
    const j = await newJob()
    jest.setSystemTime(new Date('2026-12-01T00:00:10Z'))
    await commit(j, 0, 2000)
    await finish(j)
    expect(await settleJob(j.jobId)).toBe(true)
    expect(await cell('2026-11')).toEqual({ used: 2000, reserved: 0 })
    expect(await cell('2026-12')).toEqual({ used: 0, reserved: 0 })
    expect((await jobRow(j.jobId)).creditYearMonth).toBe('2026-11')
  })

  it('동시성(강제): 한도 근처에서 예약 두 건과 커밋 하나가 동시에 와도 used + reserved <= quota', async () => {
    setEnv({
      AGENT_CREDIT_ENFORCE: '1',
      AGENT_CREDIT_RESERVE_MICROUSD: '10000',
      AGENT_CREDIT_STEP_MICROUSD: '3000',
      AGENT_CREDIT_MONTHLY_QUOTA_MICROUSD: '25000',
    })
    const a = await newJob() // 10000
    const results = await Promise.allSettled([newJob(), newJob(), commit(a, 0, 4000)])
    const created = results.slice(0, 2).filter((r) => r.status === 'fulfilled')
    const rejected = results.slice(0, 2).filter((r) => r.status === 'rejected')
    expect(created).toHaveLength(1) // 10000*3 > 25000 → 하나는 거부
    expect(rejected).toHaveLength(1)
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(AgentCreditExceededError)
    const c = await cell()
    expect(c.used + c.reserved).toBeLessThanOrEqual(25000)
    await expectI4()
    // 거부된 생성은 Job·턴을 남기지 않는다(전체 롤백)
    expect(await prisma.agentJob.count({ where: { spaceId: fx.SPACE_ID } })).toBe(2)
    expect(await prisma.agentTurn.count({ where: { spaceId: fx.SPACE_ID } })).toBe(2)
  })

  it('초과: 예약 소진 뒤 TOPUP 성공이면 계속, 실패면 stop(강제), 그림자면 계속', async () => {
    setEnv({
      AGENT_CREDIT_ENFORCE: '1',
      AGENT_CREDIT_RESERVE_MICROUSD: '10000',
      AGENT_CREDIT_STEP_MICROUSD: '3000',
      AGENT_CREDIT_MONTHLY_QUOTA_MICROUSD: '14000',
    })
    const j = await newJob()
    await commit(j, 0, 9000) // 남은 예약 1000 < STEP
    expect(await beginCall(j.jobId, j.id, 1, 60_000)).toBe('continue') // 9000+1000+3000 = 13000 <= 14000
    expect(await cell()).toEqual({ used: 9000, reserved: 4000 })
    expect(await beginCall(j.jobId, j.id, 1, 60_000)).toBe('continue') // 같은 index 는 멱등(중복 예약 없음)
    expect(await cell()).toEqual({ used: 9000, reserved: 4000 })
    await commit(j, 1, 3500) // 남은 예약 500
    expect(await beginCall(j.jobId, j.id, 2, 60_000)).toBe('stop') // 12500+500+3000 > 14000
    expect(await cell()).toEqual({ used: 12500, reserved: 500 })
    await expectI4()
    setEnv({ AGENT_CREDIT_RESERVE_MICROUSD: '10000', AGENT_CREDIT_STEP_MICROUSD: '3000' }) // 그림자
    expect(await beginCall(j.jobId, j.id, 2, 60_000)).toBe('continue')
    expect(await cell()).toEqual({ used: 12500, reserved: 3500 })
  })

  it('종료·정산된 Job 에는 TOPUP 없이 stop — commit → cancel → settle → beginCall, 예약 0 유지·I4', async () => {
    setEnv({
      AGENT_CREDIT_ENFORCE: '1',
      AGENT_CREDIT_RESERVE_MICROUSD: '10000',
      AGENT_CREDIT_STEP_MICROUSD: '3000',
      AGENT_CREDIT_MONTHLY_QUOTA_MICROUSD: '100000',
    })
    const j = await newJob()
    await commit(j, 0, 9000) // 남은 예약 1000 < STEP
    await cancelJob(j.jobId, fx.USER_ID)
    expect(await settleJob(j.jobId)).toBe(true)
    expect(await beginCall(j.jobId, j.id, 1, 60_000)).toBe('stop')
    expect(await cell()).toEqual({ used: 9000, reserved: 0 })
    expect(await prisma.agentCreditEntry.count({ where: { jobId: j.jobId, kind: 'TOPUP' } })).toBe(
      0
    )
    expect((await jobRow(j.jobId)).creditCall).toBeNull()
    await expectI4()
  })

  it('중간 장애: 응답 2개 커밋 뒤 루프 예외 → 원장 2행, UsageEvent 2행, 정산 뒤 남은 예약 0', async () => {
    const j = await newJob()
    await startTurn(j.id)
    await beginCall(j.jobId, j.id, 0, 60_000)
    await commit(j, 0, 1000)
    await beginCall(j.jobId, j.id, 1, 60_000)
    await commit(j, 1, 1000)
    await beginCall(j.jobId, j.id, 2, 60_000)
    await endCall(j.jobId, 2) // 세 번째 호출이 오류 — 응답 없음
    await finishTurn(j.id, { ok: false, error: 'boom' }, 'r')
    expect(await settleJob(j.jobId)).toBe(true)
    expect(await prisma.agentCreditEntry.count({ where: { jobId: j.jobId, kind: 'COMMIT' } })).toBe(
      2
    )
    expect(await prisma.usageEvent.count({ where: { workId: `work-${j.id}` } })).toBe(2)
    expect(await cell()).toEqual({ used: 2000, reserved: 0 })
  })

  it('취소: beginCall 은 종료된 Job 이면 stop', async () => {
    const j = await newJob()
    expect(await beginCall(j.jobId, j.id, 0, 60_000)).toBe('continue')
    await cancelJob(j.jobId, fx.USER_ID)
    expect(await beginCall(j.jobId, j.id, 1, 60_000)).toBe('stop')
  })

  it('취소 직후 경합: 호출 중 취소 → 정산 보류 → B 예약 실패 → 늦은 커밋 → 정산 → B 성공, 항상 used+reserved <= quota', async () => {
    setEnv({
      AGENT_CREDIT_ENFORCE: '1',
      AGENT_CREDIT_RESERVE_MICROUSD: '10000',
      AGENT_CREDIT_STEP_MICROUSD: '3000',
      AGENT_CREDIT_MONTHLY_QUOTA_MICROUSD: '14000',
    })
    const within = async () => {
      const c = await cell()
      expect(c.used + c.reserved).toBeLessThanOrEqual(14000)
    }
    const a = await newJob()
    await startTurn(a.id)
    await beginCall(a.jobId, a.id, 0, 60_000)
    await cancelJob(a.jobId, fx.USER_ID)
    expect(await settleJob(a.jobId)).toBe(false) // ① creditCall 때문에 건너뜀
    await expect(newJob()).rejects.toBeInstanceOf(AgentCreditExceededError) // ② B 예약 실패
    await within()
    await commit(a, 0, 4000) // ③ 늦은 응답: 예약에서 사용으로
    expect(await cell()).toEqual({ used: 4000, reserved: 6000 })
    await within()
    expect(await settleJob(a.jobId)).toBe(true) // ④
    expect(await cell()).toEqual({ used: 4000, reserved: 0 })
    await newJob() // 4000 + 10000 <= 14000
    await within()
    await expectI4()
  })

  it('커밋 지연: 유예(5분) 전에는 settle 이 건너뛰고 B 예약이 실패, 커밋 뒤에는 성공', async () => {
    setEnv({
      AGENT_CREDIT_ENFORCE: '1',
      AGENT_CREDIT_RESERVE_MICROUSD: '10000',
      AGENT_CREDIT_STEP_MICROUSD: '3000',
      AGENT_CREDIT_MONTHLY_QUOTA_MICROUSD: '14000',
    })
    const a = await newJob()
    await startTurn(a.id)
    await beginCall(a.jobId, a.id, 0, 1_000)
    await finishTurn(a.id, { ok: false, error: 'late' }, 'r')
    const afterDeadline = new Date(Date.now() + 60_000) // deadline 은 지났지만 유예 안
    expect(await recoverStaleCalls(afterDeadline)).toBe(0)
    expect(await settleJob(a.jobId)).toBe(false)
    await expect(newJob()).rejects.toBeInstanceOf(AgentCreditExceededError)
    await commit(a, 0, 2000)
    expect(await settleJob(a.jobId)).toBe(true)
    await newJob()
    const c = await cell()
    expect(c.used + c.reserved).toBeLessThanOrEqual(14000)
  })

  it('복구 확정: 유예를 넘기면 ESTIMATE 커밋 → 정산, 늦은 실제 커밋은 차액만 반영(작으면 감소·크면 증가)', async () => {
    for (const [actual, expectUsed] of [
      [1000, 1000],
      [5000, 5000],
    ] as const) {
      const j = await newJob()
      await startTurn(j.id)
      await beginCall(j.jobId, j.id, 0, 1_000)
      await finishTurn(j.id, { ok: false, error: 'dead' }, 'r')
      const later = new Date(Date.now() + 6 * 60_000)
      expect(await recoverStaleCalls(later)).toBe(1)
      let row = await jobRow(j.jobId)
      expect(row.creditCall).toBeNull()
      expect(N(row.creditUsedMicroUsd)).toBe(3000) // STEP
      expect(N(row.creditReservedMicroUsd)).toBe(7000)
      expect(await settleJob(j.jobId)).toBe(true)
      expect(N((await jobRow(j.jobId)).creditReservedMicroUsd)).toBe(0)
      await commit(j, 0, actual) // 늦은 실제 커밋
      row = await jobRow(j.jobId)
      expect(N(row.creditUsedMicroUsd)).toBe(expectUsed)
      const late = await prisma.agentCreditEntry.findUniqueOrThrow({
        where: { idempotencyKey: `turn:${j.id}:resp:0` },
      })
      expect(late.late).toBe(true)
      await prisma.agentCreditEntry.deleteMany({ where: { spaceId: fx.SPACE_ID } })
      await prisma.agentJob.deleteMany({ where: { id: j.jobId } })
      await prisma.workspaceAiCredit.deleteMany({ where: { spaceId: fx.SPACE_ID } })
    }
  })

  it('복구 확정과 실제 커밋이 동시에 와도 이중 계산이 없다(used = 실제 비용)', async () => {
    for (let n = 0; n < 8; n++) {
      const j = await newJob()
      await startTurn(j.id)
      await beginCall(j.jobId, j.id, 0, 1_000)
      await finishTurn(j.id, { ok: false, error: 'x' }, 'r')
      const later = new Date(Date.now() + 6 * 60_000)
      await Promise.all([recoverStaleCall(j.jobId, later), commit(j, 0, 1234)])
      const row = await jobRow(j.jobId)
      expect(N(row.creditUsedMicroUsd)).toBe(1234)
      expect(row.creditCall).toBeNull()
      await settleJob(j.jobId)
      await expectI4()
    }
  })

  it('잠금 순서: commitResponse 와 settleJob 을 동시에 50회 → 교착 없이 끝나고 I4 성립', async () => {
    const j = await newJob()
    await finish(j)
    // 풀(max 10)보다 많이 동시에 띄우면 행 잠금 뒤에 줄 선 트랜잭션이 maxWait(2s) 안에 시작하지 못한다(원격 DB).
    for (let b = 0; b < 50; b += 5) {
      const ops: Promise<unknown>[] = []
      for (let i = b; i < b + 5; i++) {
        ops.push(commit(j, i, 10))
        ops.push(settleJob(j.jobId))
      }
      await Promise.all(ops)
    }
    expect(await settleJob(j.jobId)).toBe(false)
    const row = await jobRow(j.jobId)
    expect(N(row.creditUsedMicroUsd)).toBe(500)
    expect(N(row.creditReservedMicroUsd)).toBe(0)
    await expectI4()
  })

  it('전환: 예약 없는 Job(1c 이전)은 커밋하면 월이 정해지고 used 만 증가, 정산은 RELEASE 0', async () => {
    const j = await newJob()
    // 1c 이전에 만든 것처럼 예약 흔적을 지운다
    await prisma.agentCreditEntry.deleteMany({ where: { jobId: j.jobId } })
    await prisma.agentJob.update({
      where: { id: j.jobId },
      data: { creditYearMonth: null, creditReservedMicroUsd: 0 },
    })
    await prisma.workspaceAiCredit.deleteMany({ where: { spaceId: fx.SPACE_ID } })
    await commit(j, 0, 700)
    const row = await jobRow(j.jobId)
    expect(row.creditYearMonth).toBe(currentYearMonth())
    expect(await cell()).toEqual({ used: 700, reserved: 0 })
    await finish(j)
    expect(await settleJob(j.jobId)).toBe(true)
    expect(
      await prisma.agentCreditEntry.count({ where: { jobId: j.jobId, kind: 'RELEASE' } })
    ).toBe(0)
    expect((await jobRow(j.jobId)).creditSettledAt).not.toBeNull()
  })

  it('가격 없는 모델: 그림자 = priced=false·토큰만 기록(비용 0), 강제 = 예약 거부(Job·턴 없음)', async () => {
    const j = await newJob()
    await commitResponse({
      jobId: j.jobId,
      turnId: j.id,
      index: 0,
      spaceId: fx.SPACE_ID,
      idempotencyKey: `turn:${j.id}:resp:0`,
      model: 'no-such-model',
      actor: { type: 'system', id: 'system' } as never,
      requesterUserId: fx.USER_ID,
      workId: `work-${j.id}`,
      inputTokens: 123,
      outputTokens: 45,
    })
    const e = await prisma.agentCreditEntry.findUniqueOrThrow({
      where: { idempotencyKey: `turn:${j.id}:resp:0` },
    })
    expect(e).toMatchObject({ priced: false, inputTokens: 123, outputTokens: 45 })
    expect(N(e.amountMicroUsd)).toBe(0)
    expect(await cell()).toEqual({ used: 0, reserved: 10000 })

    await prisma.agentModelPrice.deleteMany({ where: { model: MODEL } })
    setEnv({
      AGENT_CREDIT_ENFORCE: '1',
      AGENT_CREDIT_RESERVE_MICROUSD: '10',
      AGENT_CREDIT_STEP_MICROUSD: '3',
      AGENT_CREDIT_MONTHLY_QUOTA_MICROUSD: '1000000',
    })
    const before = await prisma.agentJob.count({ where: { spaceId: fx.SPACE_ID } })
    await expect(newJob()).rejects.toBeInstanceOf(AgentCreditExceededError)
    expect(await prisma.agentJob.count({ where: { spaceId: fx.SPACE_ID } })).toBe(before)
  })

  it('강제 + 포함량 미설정이면 예약을 거부한다(fail closed)', async () => {
    setEnv({
      AGENT_CREDIT_ENFORCE: '1',
      AGENT_CREDIT_RESERVE_MICROUSD: '10',
      AGENT_CREDIT_STEP_MICROUSD: '3',
    })
    await expect(newJob()).rejects.toBeInstanceOf(AgentCreditExceededError)
  })

  it('강제 + STEP 미설정·0·잘못된 RESERVE 는 config 로 거부하고 beginCall 도 stop, 그림자는 허용(fail closed)', async () => {
    const base = {
      AGENT_CREDIT_ENFORCE: '1',
      AGENT_CREDIT_MONTHLY_QUOTA_MICROUSD: '1000000',
    } as const
    const reasonOf = async () =>
      newJob().then(
        () => 'created',
        (e) => (e instanceof AgentCreditExceededError ? e.reason : 'other')
      )
    setEnv({ ...base, AGENT_CREDIT_RESERVE_MICROUSD: '10' }) // STEP 미설정
    expect(await reasonOf()).toBe('config')
    setEnv({ ...base, AGENT_CREDIT_RESERVE_MICROUSD: '10', AGENT_CREDIT_STEP_MICROUSD: '0' })
    expect(await reasonOf()).toBe('config')
    setEnv({ ...base, AGENT_CREDIT_RESERVE_MICROUSD: '-5', AGENT_CREDIT_STEP_MICROUSD: '3' })
    expect(await reasonOf()).toBe('config')
    setEnv({ ...base, AGENT_CREDIT_RESERVE_MICROUSD: '10', AGENT_CREDIT_STEP_MICROUSD: '3' })
    const j = await newJob()
    setEnv({ ...base, AGENT_CREDIT_RESERVE_MICROUSD: '10' }) // 운영 중 설정이 깨져도 호출은 막는다
    expect(await beginCall(j.jobId, j.id, 0, 60_000)).toBe('stop')
    setEnv({ AGENT_CREDIT_RESERVE_MICROUSD: '10' }) // 그림자: STEP 이 없어도 막지 않는다
    expect(await reasonOf()).toBe('created')
  })
})
