/**
 * /api/cron/agent-jobs-tick 본체 — Job 복구(I5)·카드 갱신·승인 건수 재조정(I6).
 * 280초 예산을 단계별 몫으로 나누고, 앞 단계가 시간을 넘겨도 각 단계가 최소 처리량을 보장받는다.
 */
import { prisma } from '@/lib/prisma'
import { withTxRetry } from '@/lib/concurrency'
import { CALL_NEEDS_MS } from '@/lib/agent/turns/reply'
import { remainingMs, type Deadline } from '@/lib/agent/turns/types'
import { recoverStaleCall, settleJob, staleCallJobIds } from '@/lib/agent/billing/credit-ledger'
import { deliverJobCard } from './card'
import { lockJob, setJobStatus, TERMINAL_JOB_STATUSES } from './state'

export const BUDGET_MS = 280_000
/** 함수 maxDuration(300초) 앞의 하드 마감 — 최소 처리량 항목도 이 시각을 넘겨 시작하지 않는다. */
export const HARD_BUDGET_MS = 295_000
const RECONCILE_BATCH = 50
const RECONCILE_WINDOW_MS = 72 * 60 * 60 * 1000
const CANDIDATES = 100

type Hooks = { afterItem?: (phase: string) => void }
type Counts = { processed: number; remaining: number; recovered?: number }

/** 각 단계의 몫과 최소 처리량(앞 단계가 마감을 넘겨도 이만큼은 처리한다). */
export const PHASES = [
  { name: 'recover', shareMs: 40_000, min: 5, itemMs: 5_000 },
  { name: 'settle', shareMs: 60_000, min: 0, itemMs: 0 },
  { name: 'cards', shareMs: 120_000, min: 5, itemMs: 2 * CALL_NEEDS_MS },
  { name: 'reconcile', shareMs: 60_000, min: 1, itemMs: 5_000 }, // 한 번의 DB 갱신(항목 순회 아님)
] as const

/** 단계 i 뒤에 남은 단계들의 최소 처리 시간 합 — 앞 단계는 하드 마감에서 이만큼을 남겨 둔다. */
const reservedAfter = (i: number) =>
  PHASES.slice(i + 1).reduce((sum, p) => sum + p.min * p.itemMs, 0)

/**
 * 항목 순회. 최소 처리량 안의 항목은 단계 마감이 지나도 시작하고(Slack 호출 하나는 할 수 있게 마감을 늘려 준다),
 * 그 뒤에는 남은 시간이 CALL_NEEDS_MS(6초) 미만이면 새 항목을 시작하지 않는다.
 * 어떤 항목도 stopAt(하드 마감 − 뒤 단계 예약분)까지 itemMs 가 안 남았으면 시작하지 않는다.
 */
async function eachItem<T>(
  phase: string,
  items: T[],
  deadline: Deadline,
  min: number,
  itemMs: number,
  stopAt: number,
  fn: (item: T, itemDeadline: Deadline) => Promise<void>,
  hooks?: Hooks
): Promise<Counts> {
  let processed = 0
  for (const item of items) {
    const must = processed < min
    if (stopAt - Date.now() < itemMs) break
    if (!must && remainingMs(deadline) < CALL_NEEDS_MS) break
    const d = must
      ? { endsAt: Math.min(Math.max(deadline.endsAt, Date.now() + 2 * CALL_NEEDS_MS), stopAt) }
      : deadline
    await fn(item, d)
    processed++
    hooks?.afterItem?.(phase)
  }
  return { processed, remaining: items.length - processed }
}

/** 비종료인데 진행 중인 턴이 없는 Job 을 턴 상태로 맞춘다(턴이 없으면 FAILED). 잠금 순서 1(Job) 만 쓴다. */
export async function recoverOne(jobId: string): Promise<string> {
  return withTxRetry(() =>
    prisma.$transaction(async (tx) => {
      const job = await lockJob(tx, jobId)
      if (!job || TERMINAL_JOB_STATUSES.includes(job.status)) return 'skip'
      const turns = await tx.agentTurn.findMany({
        where: { jobId },
        select: { status: true },
        orderBy: { createdAt: 'desc' },
      })
      if (turns.some((t) => t.status === 'QUEUED' || t.status === 'RUNNING')) return 'skip'
      const next = turns[0]?.status === 'DONE' ? 'DONE' : 'FAILED'
      await setJobStatus(tx, jobId, next)
      return next
    })
  )
}

export async function recoverJobs(
  deadline: Deadline,
  min: number,
  stopAt = Infinity,
  hooks?: Hooks
): Promise<Counts> {
  const ids = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT j.id FROM "AgentJob" j
    WHERE j.status NOT IN ('DONE', 'FAILED', 'CANCELED')
      AND NOT EXISTS (SELECT 1 FROM "AgentTurn" t WHERE t."jobId" = j.id AND t.status IN ('QUEUED', 'RUNNING'))
    ORDER BY j."createdAt" ASC LIMIT ${CANDIDATES + 1}`
  return eachItem(
    'recover',
    ids,
    deadline,
    min,
    PHASES[0].itemMs,
    stopAt,
    (r) => recoverOne(r.id).then(() => {}),
    hooks
  )
}

/**
 * 크레딧 정산 단계. 먼저 유예(5분)를 넘긴 호출 상태를 추정 커밋으로 확정하고(복구 확정, recovered),
 * 종료됐는데 미정산인 Job 을 finishedAt 오래된 순으로 정산한다(processed). 둘 다 같은 예산 순회를 쓰고,
 * 항목마다 오류를 격리해(jobId 로 로그) Job 하나가 단계·뒤 단계를 막지 않는다. 호출 상태가 남은 Job 은 건너뛴다(I7).
 */
export async function settleJobs(
  deadline: Deadline,
  min: number,
  stopAt = Infinity,
  hooks?: Hooks
): Promise<Counts> {
  const stale = await staleCallJobIds(new Date(), CANDIDATES + 1)
  const rec = await eachItem(
    'settle',
    stale,
    deadline,
    min,
    PHASES[1].itemMs,
    stopAt,
    async (id) => {
      try {
        await recoverStaleCall(id)
      } catch (e) {
        console.error(`[agent-jobs-tick] recoverStaleCall failed jobId=${id}`, e)
      }
    },
    hooks
  )
  const ids = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT j.id FROM "AgentJob" j
    WHERE j.status IN ('DONE', 'FAILED', 'CANCELED') AND j."creditSettledAt" IS NULL AND j."creditCall" IS NULL
    ORDER BY j."finishedAt" ASC NULLS FIRST LIMIT ${CANDIDATES + 1}`
  const settled = await eachItem(
    'settle',
    ids,
    deadline,
    min,
    PHASES[1].itemMs,
    stopAt,
    async (r) => {
      try {
        await settleJob(r.id)
      } catch (e) {
        console.error(`[agent-jobs-tick] settleJob failed jobId=${r.id}`, e)
      }
    },
    hooks
  )
  return {
    processed: settled.processed,
    recovered: rec.processed,
    remaining: settled.remaining + rec.remaining,
  }
}

export async function deliverDirtyCards(
  deadline: Deadline,
  min: number,
  stopAt = Infinity,
  hooks?: Hooks
): Promise<Counts> {
  const ids = await prisma.agentJob.findMany({
    where: {
      cardStatus: { not: 'FAILED' },
      cardDirtyAt: { not: null },
      OR: [{ cardLeaseUntil: null }, { cardLeaseUntil: { lt: new Date() } }],
    },
    orderBy: { cardDirtyAt: 'asc' },
    take: CANDIDATES + 1, // 하나 더 읽어 backlog 가 후보 상한을 넘는지 드러낸다
    select: { id: true },
  })
  return eachItem(
    'cards',
    ids,
    deadline,
    min,
    PHASES[2].itemMs,
    stopAt,
    (r, d) => deliverJobCard(r.id, d).then(() => {}),
    hooks
  )
}

/**
 * 승인 건수 재조정 — 권위 있는 경로. 오래 검사 안 된 순(cardReconciledAt NULLS FIRST)으로 50건을 한 번에 보고
 * 검사한 행마다 cardReconciledAt 을 갱신해 대상 전체를 순환한다. 건수가 다르고 카드가 이미 최신 버전이면 stateVersion+1.
 */
export async function reconcileJobCards(): Promise<Counts> {
  const now = new Date()
  const where = {
    cardStatus: 'POSTED',
    OR: [
      { status: { notIn: [...TERMINAL_JOB_STATUSES] } },
      { finishedAt: { gte: new Date(now.getTime() - RECONCILE_WINDOW_MS) } },
    ],
  }
  const rows = await prisma.agentJob.findMany({
    where,
    orderBy: [{ cardReconciledAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
    take: RECONCILE_BATCH,
    select: { id: true },
  })
  if (rows.length === 0) return { processed: 0, remaining: 0 }
  const ids = rows.map((r) => r.id)
  // 겹친 실행과 교착하지 않게 행을 id 순으로 잠그고(이미 잠긴 행은 건너뛴다) 갱신한다.
  const updated = await prisma.$executeRaw`
    WITH locked AS (
      SELECT id FROM "AgentJob" WHERE id = ANY(${ids}::text[]) ORDER BY id FOR UPDATE SKIP LOCKED),
    cnt AS (
      SELECT t."jobId" AS id, COUNT(a.id)::int AS n
      FROM "AgentTurn" t
      JOIN "AgentPendingAction" a ON a."workId" = t."workId"
        AND a.status::text = 'PENDING' AND a."expiresAt" > ${now}
      WHERE t."jobId" = ANY(${ids}::text[])
      GROUP BY t."jobId")
    UPDATE "AgentJob" j SET
      "cardReconciledAt" = ${now},
      "stateVersion" = j."stateVersion" + (CASE WHEN COALESCE(c.n, 0) <> j."cardApprovalCount"
        AND j."cardRenderedVersion" >= j."stateVersion" THEN 1 ELSE 0 END),
      "cardDirtyAt" = CASE WHEN COALESCE(c.n, 0) <> j."cardApprovalCount"
        AND j."cardRenderedVersion" >= j."stateVersion" THEN COALESCE(j."cardDirtyAt", ${now})
        ELSE j."cardDirtyAt" END
    FROM locked l
    LEFT JOIN cnt c ON c.id = l.id
    WHERE j.id = l.id`
  const total = await prisma.agentJob.count({ where })
  return { processed: updated, remaining: Math.max(0, total - updated) }
}

/** 단계별 처리 수·남은 수를 돌려준다(withCronRun 기록에서 backlog 를 본다). Job 이 하나도 없으면 바로 끝난다. */
export async function runJobsTick(hooks?: Hooks): Promise<Record<string, unknown>> {
  // 플래그가 꺼져 Job 이 한 번도 만들어지지 않은 환경은 쿼리 한 번으로 끝난다.
  if (!(await prisma.agentJob.findFirst({ select: { id: true } }))) return { skipped: 'no jobs' }
  const startedAt = Date.now()
  const end = startedAt + BUDGET_MS
  const hardEnd = startedAt + HARD_BUDGET_MS
  const out: Record<string, unknown> = {}
  let carry = 0
  for (const [i, ph] of PHASES.entries()) {
    const stopAt = hardEnd - reservedAfter(i)
    const start = Date.now()
    const deadline = { endsAt: Math.min(start + ph.shareMs + carry, end) }
    if (ph.name === 'recover') out.recover = await recoverJobs(deadline, ph.min, stopAt, hooks)
    else if (ph.name === 'settle') out.settle = await settleJobs(deadline, ph.min, stopAt, hooks)
    else if (ph.name === 'cards')
      out.cards = await deliverDirtyCards(deadline, ph.min, stopAt, hooks)
    else out.reconcile = await reconcileJobCards()
    carry = Math.max(0, deadline.endsAt - Date.now())
  }
  out.elapsedMs = Date.now() - startedAt
  return out
}
