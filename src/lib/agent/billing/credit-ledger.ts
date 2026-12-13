/**
 * 에이전트 Job 토큰 원가 크레딧 원장 (1단계 Task 8).
 * 금액은 micro USD(BigInt). 모든 변경은 "원장 행 INSERT(멱등 키) → 칸·Job UPDATE" 를 한 트랜잭션에서 하고,
 * 잠금 순서는 Job 행(1) → 크레딧 칸(5)이다. 청구 월 = Job 의 예약 월(creditYearMonth).
 * AGENT_CREDIT_ENFORCE 가 꺼져 있으면(기본) 기록·정산만 하고 막지 않는다.
 */
import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { withTxRetry } from '@/lib/concurrency'
import { currentYearMonth, ensureCreditRow } from '@/lib/ai/credit'
import { recordResponseUsage, type ResponseUsageInput } from '@/lib/agent/llm/usage'
import { TERMINAL_JOB_STATUSES } from '@/lib/agent/jobs/state'

type Tx = Prisma.TransactionClient

/** 호출 상태 복구 유예 — creditCall.deadlineAt 뒤 이만큼 지나도 커밋이 없으면 추정 커밋으로 확정한다. */
export const RECOVER_GRACE_MS = 5 * 60_000

export class AgentCreditExceededError extends Error {
  constructor(readonly reason: 'quota' | 'price' | 'config') {
    super(
      reason === 'price'
        ? 'agent credit: model price missing'
        : reason === 'config'
          ? 'agent credit: step/reserve env invalid'
          : 'agent credit: quota exceeded'
    )
  }
}

export const enforceOn = () => process.env.AGENT_CREDIT_ENFORCE === '1'

/** 비음수 정수 env 만 인정한다. 미설정·잘못된 값은 0 — 값을 지어내지 않는다(미결정 4·5). */
function envMicroUsd(name: string): bigint {
  const v = process.env[name]?.trim()
  return v && /^\d+$/.test(v) ? BigInt(v) : BigInt(0)
}
/** Job 생성 때 예약할 금액(AGENT_CREDIT_RESERVE_MICROUSD). */
export const reserveAmountMicroUsd = () => envMicroUsd('AGENT_CREDIT_RESERVE_MICROUSD')
/** 한 응답 상한 추정·추가 예약 단계(AGENT_CREDIT_STEP_MICROUSD). 0 이면 추가 예약을 하지 않는다. */
export const stepAmountMicroUsd = () => envMicroUsd('AGENT_CREDIT_STEP_MICROUSD')
/** 강제 모드의 설정 검증 — STEP 은 양수, RESERVE 는 (설정했다면) 비음수 정수여야 한다. */
const creditConfigValid = () => {
  const r = process.env.AGENT_CREDIT_RESERVE_MICROUSD?.trim()
  return stepAmountMicroUsd() > BigInt(0) && (!r || /^\d+$/.test(r))
}
/** 월 포함량 기본값(칸의 quota 가 null 일 때). 미설정이면 null — 강제 모드에서는 예약이 거부된다(fail closed). */
const envQuota = (): bigint | null => {
  const v = process.env.AGENT_CREDIT_MONTHLY_QUOTA_MICROUSD?.trim()
  return v && /^\d+$/.test(v) ? BigInt(v) : null
}

type Price = { inputMicroUsdPerMTok: bigint; outputMicroUsdPerMTok: bigint }

/** 원가(micro USD, 올림). 가격이 없으면 null(= priced=false, 비용 알 수 없음). */
export function costMicroUsd(price: Price | null, inputTokens: number, outputTokens: number) {
  if (!price) return null
  const num =
    BigInt(inputTokens) * price.inputMicroUsdPerMTok +
    BigInt(outputTokens) * price.outputMicroUsdPerMTok
  return (num + BigInt(999_999)) / BigInt(1_000_000)
}

/** 예약에서 사용으로 옮길 양. */
export const moveOf = (cost: bigint, reserved: bigint) => (cost < reserved ? cost : reserved)

type CreditCall = { index: number; turnId: string; deadlineAt: string }
type LockedJob = {
  status: string
  spaceId: string
  ym: string | null
  reserved: bigint
  used: bigint
  call: CreditCall | null
  settledAt: Date | null
}

/** 잠금 순서 1 — Job 행을 FOR UPDATE 로 읽는다. */
async function lockCreditJob(tx: Tx, jobId: string): Promise<LockedJob | null> {
  const rows = await tx.$queryRaw<LockedJob[]>`
    SELECT "status", "spaceId", "creditYearMonth" AS ym, "creditReservedMicroUsd" AS reserved,
      "creditUsedMicroUsd" AS used, "creditCall" AS call, "creditSettledAt" AS "settledAt"
    FROM "AgentJob" WHERE "id" = ${jobId} FOR UPDATE`
  return rows[0] ?? null
}

/** 월 칸이 없으면 만든다(있으면 그대로). 이미지·텍스트 포함량 env 기본값이 같도록 기존 ensureCreditRow 를 쓴다. */
const ensureCell = (tx: Tx, spaceId: string, ym: string) => ensureCreditRow(spaceId, ym, tx)

/** 예약 추가(칸의 reserved += amount). 강제 모드는 포함량 안일 때만 — 포함량이 없으면 거부한다. 성공 여부. */
async function addReservation(
  tx: Tx,
  spaceId: string,
  ym: string,
  amount: bigint
): Promise<boolean> {
  if (!enforceOn()) {
    await tx.$executeRaw`
      UPDATE "WorkspaceAiCredit" SET "agentCreditReservedMicroUsd" = "agentCreditReservedMicroUsd" + ${amount}::bigint,
        "updatedAt" = now()
      WHERE "spaceId" = ${spaceId} AND "yearMonth" = ${ym}`
    return true
  }
  const q = envQuota()
  const n = await tx.$executeRaw`
    UPDATE "WorkspaceAiCredit" SET "agentCreditReservedMicroUsd" = "agentCreditReservedMicroUsd" + ${amount}::bigint,
      "updatedAt" = now()
    WHERE "spaceId" = ${spaceId} AND "yearMonth" = ${ym}
      AND COALESCE("agentCreditQuotaMicroUsd", ${q}::bigint) IS NOT NULL
      AND "agentCreditUsedMicroUsd" + "agentCreditReservedMicroUsd" + ${amount}::bigint
        <= COALESCE("agentCreditQuotaMicroUsd", ${q}::bigint)`
  return n === 1
}

type EntryInput = {
  spaceId: string
  jobId: string
  turnId?: string
  kind: 'RESERVE' | 'TOPUP' | 'COMMIT' | 'ESTIMATE' | 'RELEASE'
  yearMonth: string
  amount: bigint
  inputTokens?: number
  outputTokens?: number
  model?: string
  priced?: boolean
  late?: boolean
  key: string
}

/** 원장 행을 멱등 키로 먼저 넣는다. 이미 있으면 false(호출자는 아무것도 더 하지 않는다). P2002 로 트랜잭션을 깨지 않는다. */
async function insertEntry(tx: Tx, e: EntryInput): Promise<boolean> {
  const r = await tx.agentCreditEntry.createMany({
    data: [
      {
        spaceId: e.spaceId,
        jobId: e.jobId,
        turnId: e.turnId ?? null,
        kind: e.kind,
        yearMonth: e.yearMonth,
        amountMicroUsd: e.amount,
        inputTokens: e.inputTokens ?? 0,
        outputTokens: e.outputTokens ?? 0,
        model: e.model ?? null,
        priced: e.priced ?? true,
        late: e.late ?? false,
        idempotencyKey: e.key,
      },
    ],
    skipDuplicates: true,
  })
  return r.count === 1
}

/** 칸·Job 의 used/reserved 를 같은 양만큼 움직인다(I4). usedDelta 는 음수일 수 있다(늦은 커밋이 추정보다 작을 때). */
async function applyAmounts(
  tx: Tx,
  jobId: string,
  spaceId: string,
  ym: string,
  usedDelta: bigint,
  move: bigint
): Promise<void> {
  await ensureCell(tx, spaceId, ym)
  await tx.$executeRaw`
    UPDATE "WorkspaceAiCredit" SET
      "agentCreditUsedMicroUsd" = "agentCreditUsedMicroUsd" + ${usedDelta}::bigint,
      "agentCreditReservedMicroUsd" = "agentCreditReservedMicroUsd" - ${move}::bigint,
      "updatedAt" = now()
    WHERE "spaceId" = ${spaceId} AND "yearMonth" = ${ym}`
  await tx.$executeRaw`
    UPDATE "AgentJob" SET
      "creditYearMonth" = COALESCE("creditYearMonth", ${ym}),
      "creditUsedMicroUsd" = "creditUsedMicroUsd" + ${usedDelta}::bigint,
      "creditReservedMicroUsd" = "creditReservedMicroUsd" - ${move}::bigint
    WHERE "id" = ${jobId}`
}

/**
 * Job 생성 트랜잭션(createJobWithTurn ②)에서 부른다. Job 행은 이 트랜잭션에서 방금 만든 새 행이다.
 * 강제 모드에서 가격표에 모델이 없거나 포함량이 모자라면 AgentCreditExceededError — 트랜잭션이 롤백되어 Job·턴이 없다.
 */
export async function reserveInTx(
  tx: Tx,
  a: { jobId: string; spaceId: string; model: string }
): Promise<void> {
  const amount = reserveAmountMicroUsd()
  const ym = currentYearMonth()
  if (enforceOn() && !creditConfigValid()) throw new AgentCreditExceededError('config')
  if (enforceOn() && !(await tx.agentModelPrice.findUnique({ where: { model: a.model } })))
    throw new AgentCreditExceededError('price')
  await ensureCell(tx, a.spaceId, ym)
  await insertEntry(tx, {
    spaceId: a.spaceId,
    jobId: a.jobId,
    kind: 'RESERVE',
    yearMonth: ym,
    amount,
    key: `job:${a.jobId}:reserve`,
  })
  if (!(await addReservation(tx, a.spaceId, ym, amount)))
    throw new AgentCreditExceededError('quota')
  await tx.$executeRaw`
    UPDATE "AgentJob" SET "creditYearMonth" = ${ym}, "creditReservedMicroUsd" = ${amount}::bigint
    WHERE "id" = ${a.jobId}`
}

class HeadroomDenied extends Error {}

/**
 * 모델 호출 직전 — 한 트랜잭션·한 Job 잠금에서 ① 종료·정산된 Job 이면 'stop' ② 초과 규칙(남은 예약이 한 응답 상한 추정
 * STEP 미만이면 한 단계 추가 예약, 강제 모드에서 실패하면 'stop') ③ 호출 상태 기록 순으로 한다.
 * 호출 상태를 커밋한 뒤에만 호출을 보낸다. 그림자 모드는 막지 않고, STEP 이 0 이면 추가 예약을 하지 않는다(강제 모드는 stop — fail closed).
 */
export async function beginCall(
  jobId: string,
  turnId: string,
  index: number,
  budgetMs: number
): Promise<'continue' | 'stop'> {
  const call: CreditCall = {
    index,
    turnId,
    deadlineAt: new Date(Date.now() + budgetMs).toISOString(),
  }
  const step = stepAmountMicroUsd()
  if (enforceOn() && !creditConfigValid()) return 'stop'
  try {
    return await withTxRetry(() =>
      prisma.$transaction(async (tx) => {
        const job = await lockCreditJob(tx, jobId)
        if (!job || job.settledAt || TERMINAL_JOB_STATUSES.includes(job.status as never))
          return 'stop' as const
        if (step > BigInt(0) && job.ym && job.reserved < step) {
          const fresh = await insertEntry(tx, {
            spaceId: job.spaceId,
            jobId,
            kind: 'TOPUP',
            yearMonth: job.ym,
            amount: step,
            key: `job:${jobId}:topup:${index}`,
          })
          if (fresh) {
            if (!(await addReservation(tx, job.spaceId, job.ym, step))) throw new HeadroomDenied()
            await tx.$executeRaw`
              UPDATE "AgentJob" SET "creditReservedMicroUsd" = "creditReservedMicroUsd" + ${step}::bigint
              WHERE "id" = ${jobId}`
          }
        }
        await tx.$executeRaw`
          UPDATE "AgentJob" SET "creditCall" = ${JSON.stringify(call)}::jsonb WHERE "id" = ${jobId}`
        return 'continue' as const
      })
    )
  } catch (e) {
    if (e instanceof HeadroomDenied) return 'stop'
    throw e
  }
}

/** SDK 가 오류를 돌려 응답이 없다고 확정된 호출 — 같은 index 의 호출 상태만 지운다(응답을 받았으면 commitResponse). */
export async function endCall(jobId: string, index: number): Promise<void> {
  await prisma.$executeRaw`
    UPDATE "AgentJob" SET "creditCall" = NULL
    WHERE "id" = ${jobId} AND ("creditCall"->>'index')::int = ${index}`
}

export type CommitInput = ResponseUsageInput & { jobId: string; turnId: string; index: number }

/**
 * 모델 응답 하나를 기록한다 — 원장 COMMIT, UsageEvent·일일 집계(recordResponseUsage), 호출 상태 해제,
 * 예약→사용 이동을 한 트랜잭션에서. 같은 키는 한 번만 반영된다.
 * 추정(ESTIMATE) 뒤에 온 실제 커밋은 차액만 반영하고 late=true 로 남긴다.
 */
export async function commitResponse(a: CommitInput): Promise<void> {
  await withTxRetry(() =>
    prisma.$transaction(async (tx) => {
      const job = await lockCreditJob(tx, a.jobId)
      if (!job) {
        await recordResponseUsage(tx, a)
        return
      }
      const ym = job.ym ?? currentYearMonth() // 1c 이전 Job(전환 경로): 예약 없이 used 만 올린다
      const price = await tx.agentModelPrice.findUnique({ where: { model: a.model } })
      const cost = costMicroUsd(price, a.inputTokens, a.outputTokens)
      const amount = cost ?? BigInt(0)
      const est = await tx.agentCreditEntry.findUnique({
        where: { idempotencyKey: `${a.idempotencyKey}:est` },
        select: { amountMicroUsd: true },
      })
      const fresh = await insertEntry(tx, {
        spaceId: a.spaceId,
        jobId: a.jobId,
        turnId: a.turnId,
        kind: 'COMMIT',
        yearMonth: ym,
        amount,
        inputTokens: a.inputTokens,
        outputTokens: a.outputTokens,
        model: a.model,
        priced: cost !== null,
        late: !!est,
        key: a.idempotencyKey,
      })
      if (!fresh) return
      await recordResponseUsage(tx, a)
      const usedDelta = est ? amount - est.amountMicroUsd : amount
      const move = est ? BigInt(0) : moveOf(amount, job.reserved)
      await applyAmounts(tx, a.jobId, a.spaceId, ym, usedDelta, move)
      await tx.$executeRaw`
        UPDATE "AgentJob" SET "creditCall" = NULL
        WHERE "id" = ${a.jobId} AND ("creditCall"->>'index')::int = ${a.index}`
    })
  )
}

/**
 * 종료된 Job 의 남은 예약을 예약 월 칸에 돌려준다. 호출 상태(creditCall)가 남아 있으면 시간과 무관하게 미룬다(I7).
 * 이미 정산됐거나 비종료면 건너뛴다. 정산했으면 true.
 */
export async function settleJob(jobId: string): Promise<boolean> {
  return withTxRetry(() =>
    prisma.$transaction(async (tx) => {
      const job = await lockCreditJob(tx, jobId)
      if (!job || job.settledAt || job.call) return false
      if (!TERMINAL_JOB_STATUSES.includes(job.status as never)) return false
      if (job.ym && job.reserved > BigInt(0)) {
        const fresh = await insertEntry(tx, {
          spaceId: job.spaceId,
          jobId,
          kind: 'RELEASE',
          yearMonth: job.ym,
          amount: job.reserved,
          key: `job:${jobId}:settle`,
        })
        if (!fresh) return false
        await tx.$executeRaw`
          UPDATE "WorkspaceAiCredit" SET
            "agentCreditReservedMicroUsd" = "agentCreditReservedMicroUsd" - ${job.reserved}::bigint,
            "updatedAt" = now()
          WHERE "spaceId" = ${job.spaceId} AND "yearMonth" = ${job.ym}`
      }
      await tx.$executeRaw`
        UPDATE "AgentJob" SET "creditReservedMicroUsd" = 0, "creditSettledAt" = now() WHERE "id" = ${jobId}`
      return true
    })
  )
}

/**
 * 복구 확정: 호출 상태가 deadlineAt + 5분을 넘겨 남아 있으면(프로세스 사망·커밋 지연) 예약을 그냥 돌려주지 않고
 * 한 응답 상한(STEP) 만큼 ESTIMATE 로 사용 처리한 뒤 호출 상태를 지운다. 늦은 실제 커밋은 차액만 반영한다.
 */
export async function recoverStaleCall(jobId: string, now: Date = new Date()): Promise<boolean> {
  return withTxRetry(() =>
    prisma.$transaction(async (tx) => {
      const job = await lockCreditJob(tx, jobId)
      const call = job?.call
      if (!job || !call) return false
      if (new Date(call.deadlineAt).getTime() + RECOVER_GRACE_MS > now.getTime()) return false
      const ym = job.ym ?? currentYearMonth()
      const step = stepAmountMicroUsd()
      const fresh = await insertEntry(tx, {
        spaceId: job.spaceId,
        jobId,
        turnId: call.turnId,
        kind: 'ESTIMATE',
        yearMonth: ym,
        amount: step,
        key: `turn:${call.turnId}:resp:${call.index}:est`,
      })
      if (fresh) await applyAmounts(tx, jobId, job.spaceId, ym, step, moveOf(step, job.reserved))
      await tx.$executeRaw`UPDATE "AgentJob" SET "creditCall" = NULL WHERE "id" = ${jobId}`
      return true
    })
  )
}

/**
 * 복구 대상(유예를 넘긴 호출 상태)인 Job id. 유예 조건을 SQL 에서 먼저 걸어, 살아 있는 긴 호출이 LIMIT 을 채워
 * 진짜 복구 대상을 굶기지 않게 한다. 시각은 명시적 timestamptz 캐스트로 비교한다(DB 세션 시간대에 기대지 않는다).
 */
export async function staleCallJobIds(now: Date = new Date(), limit = 200): Promise<string[]> {
  const cutoff = new Date(now.getTime() - RECOVER_GRACE_MS).toISOString()
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "AgentJob"
    WHERE "creditCall" IS NOT NULL
      AND ("creditCall"->>'deadlineAt')::timestamptz <= ${cutoff}::timestamptz
    ORDER BY "createdAt" ASC LIMIT ${limit}`
  return rows.map((r) => r.id)
}

/** 복구 대상을 모두(limit 까지) 확정한다. 처리한 수. tick 은 예산 순회를 위해 staleCallJobIds 를 직접 쓴다. */
export async function recoverStaleCalls(now: Date = new Date(), limit = 200): Promise<number> {
  let n = 0
  for (const id of await staleCallJobIds(now, limit)) if (await recoverStaleCall(id, now)) n++
  return n
}
