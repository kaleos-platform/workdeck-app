/**
 * /api/cron/agent-jobs-tick 본체 — Job 복구(I5)·카드 갱신·승인 건수 재조정(I6).
 * 280초 예산을 단계별 몫으로 나누고, 앞 단계가 시간을 넘겨도 각 단계가 최소 처리량을 보장받는다.
 */
import { prisma } from '@/lib/prisma'
import { withTxRetry } from '@/lib/concurrency'
import { CALL_NEEDS_MS } from '@/lib/agent/turns/reply'
import { remainingMs, type Deadline } from '@/lib/agent/turns/types'
import { deliverJobCard } from './card'
import { lockJob, setJobStatus, TERMINAL_JOB_STATUSES } from './state'

export const BUDGET_MS = 280_000
const RECONCILE_BATCH = 50
const RECONCILE_WINDOW_MS = 72 * 60 * 60 * 1000
const CANDIDATES = 100

type Hooks = { afterItem?: (phase: string) => void }
type Counts = { processed: number; remaining: number }

/** 각 단계의 몫과 최소 처리량(앞 단계가 마감을 넘겨도 이만큼은 처리한다). */
export const PHASES = [
  { name: 'recover', shareMs: 40_000, min: 5 },
  { name: 'settle', shareMs: 60_000, min: 5 },
  { name: 'cards', shareMs: 120_000, min: 5 },
  { name: 'reconcile', shareMs: 60_000, min: RECONCILE_BATCH },
] as const

/**
 * 항목 순회. 최소 처리량 안의 항목은 마감이 지나도 시작하고(Slack 호출 하나는 할 수 있게 마감을 늘려 준다),
 * 그 뒤에는 남은 시간이 CALL_NEEDS_MS(6초) 미만이면 새 항목을 시작하지 않는다.
 */
async function eachItem<T>(
  phase: string,
  items: T[],
  deadline: Deadline,
  min: number,
  fn: (item: T, itemDeadline: Deadline) => Promise<void>,
  hooks?: Hooks
): Promise<Counts> {
  let processed = 0
  for (const item of items) {
    const must = processed < min
    if (!must && remainingMs(deadline) < CALL_NEEDS_MS) break
    const d = must
      ? { endsAt: Math.max(deadline.endsAt, Date.now() + 2 * CALL_NEEDS_MS) }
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

export async function recoverJobs(deadline: Deadline, min: number, hooks?: Hooks): Promise<Counts> {
  const ids = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT j.id FROM "AgentJob" j
    WHERE j.status NOT IN ('DONE', 'FAILED', 'CANCELED')
      AND NOT EXISTS (SELECT 1 FROM "AgentTurn" t WHERE t."jobId" = j.id AND t.status IN ('QUEUED', 'RUNNING'))
    ORDER BY j."createdAt" ASC LIMIT ${CANDIDATES}`
  return eachItem('recover', ids, deadline, min, (r) => recoverOne(r.id).then(() => {}), hooks)
}

export async function deliverDirtyCards(
  deadline: Deadline,
  min: number,
  hooks?: Hooks
): Promise<Counts> {
  const ids = await prisma.agentJob.findMany({
    where: {
      cardStatus: { not: 'FAILED' },
      cardDirtyAt: { not: null },
      OR: [{ cardLeaseUntil: null }, { cardLeaseUntil: { lt: new Date() } }],
    },
    orderBy: { cardDirtyAt: 'asc' },
    take: CANDIDATES,
    select: { id: true },
  })
  return eachItem(
    'cards',
    ids,
    deadline,
    min,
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
  const rows = await prisma.agentJob.findMany({
    where: {
      cardStatus: 'POSTED',
      OR: [
        { status: { notIn: [...TERMINAL_JOB_STATUSES] } },
        { finishedAt: { gte: new Date(now.getTime() - RECONCILE_WINDOW_MS) } },
      ],
    },
    orderBy: [{ cardReconciledAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
    take: RECONCILE_BATCH,
    select: { id: true },
  })
  if (rows.length === 0) return { processed: 0, remaining: 0 }
  const ids = rows.map((r) => r.id)
  await prisma.$executeRaw`
    WITH cnt AS (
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
    FROM (SELECT unnest(${ids}::text[]) AS id) i
    LEFT JOIN cnt c ON c.id = i.id
    WHERE j.id = i.id`
  return { processed: ids.length, remaining: 0 }
}

/** 단계별 처리 수·남은 수를 돌려준다(withCronRun 기록에서 backlog 를 본다). Job 이 하나도 없으면 바로 끝난다. */
export async function runJobsTick(hooks?: Hooks): Promise<Record<string, unknown>> {
  // 플래그가 꺼져 Job 이 한 번도 만들어지지 않은 환경은 쿼리 한 번으로 끝난다.
  if (!(await prisma.agentJob.findFirst({ select: { id: true } }))) return { skipped: 'no jobs' }
  const startedAt = Date.now()
  const end = startedAt + BUDGET_MS
  const out: Record<string, unknown> = {}
  let carry = 0
  for (const ph of PHASES) {
    const start = Date.now()
    const deadline = { endsAt: Math.min(start + ph.shareMs + carry, end) }
    if (ph.name === 'recover') out.recover = await recoverJobs(deadline, ph.min, hooks)
    else if (ph.name === 'settle') out.settle = { skipped: 'credit ledger not enabled (1c)' }
    else if (ph.name === 'cards') out.cards = await deliverDirtyCards(deadline, ph.min, hooks)
    else out.reconcile = await reconcileJobCards()
    carry = Math.max(0, deadline.endsAt - Date.now())
  }
  out.elapsedMs = Date.now() - startedAt
  return out
}
