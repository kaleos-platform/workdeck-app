import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { issueTurnCredential, revokeTurnCredential } from '@/lib/agent/identity/turn-credential'
import { newWorkId } from '@/lib/agent/work-id'
import { isRetryableTxError, withTxRetry } from '@/lib/concurrency'
import { TERMINAL_JOB_STATUSES, lockJob, setJobStatus } from '@/lib/agent/jobs/state'
import { enterLane, laneIsFree, markLaneBusy, resolveLane, type HermesLane } from './lane'
import {
  remainingMs,
  replyTextFor,
  type Deadline,
  type ExecutorKind,
  type ExecutorResult,
  type TurnInput,
} from './types'

export const QUEUED_TTL_MS = 30 * 60_000
export const EXECUTOR_TIMEOUT_MS: Record<ExecutorKind, number> = {
  workdeck: 120_000,
  hermes: 20 * 60_000,
}
export const RUNNING_TTL_MS: Record<ExecutorKind, number> = {
  workdeck: 150_000,
  hermes: 20 * 60_000 + 60_000,
}
/** 기한이 지나 정리된 작업에 붙는 사용자 안내(답글 발신함이 그대로 게시한다). */
export const TURN_TIMEOUT_NOTICE = '시간 안에 끝내지 못했습니다. 다시 요청해 주세요.'

export interface StartedTurn {
  id: string
  spaceId: string
  agentId: string
  executor: ExecutorKind
  channelId: string
  threadTs: string
  workId: string
  requesterUserId: string
  requesterSlackUserId: string
  input: TurnInput
  untrustedContext: boolean
  credentialId: string
  credential: string
  deadlineAt: Date
  /** 이 턴을 감싼 Job(없으면 null). */
  jobId: string | null
}

export interface ReapedTurn {
  id: string
  spaceId: string
  agentId: string
  channelId: string
  threadTs: string
  replyText: string
}

/** claim 트랜잭션 안 자격 발급 실패 — claimTurn 이 이것만 삼키고(턴은 QUEUED 로 롤백) 나머지는 다시 던진다. */
export class CredentialIssueError extends Error {
  constructor(readonly cause: unknown) {
    super('turn credential issue failed')
    this.name = 'CredentialIssueError'
  }
}

type ThreadKey = { spaceId: string; channelId: string; threadTs: string }

export type NewTurnInput = {
  spaceId: string
  agentId: string
  executor: ExecutorKind
  channelId: string
  threadTs: string
  messageTs: string
  requesterUserId: string
  requesterSlackUserId: string
  input: TurnInput
  untrustedContext: boolean
}

/** 새 턴 행의 데이터 — createTurn 과 createJobWithTurn(트랜잭션 안)이 공유한다. */
export const newTurnData = (i: NewTurnInput) => ({
  spaceId: i.spaceId,
  agentId: i.agentId,
  executor: i.executor,
  channelId: i.channelId,
  threadTs: i.threadTs,
  messageTs: i.messageTs,
  requesterUserId: i.requesterUserId,
  requesterSlackUserId: i.requesterSlackUserId,
  workId: newWorkId(),
  input: i.input as unknown as Prisma.InputJsonValue,
  untrustedContext: i.untrustedContext,
  deadlineAt: new Date(Date.now() + QUEUED_TTL_MS),
})

export async function createTurn(i: NewTurnInput): Promise<{ id: string; created: boolean }> {
  try {
    const row = await prisma.agentTurn.create({
      data: newTurnData(i),
      select: { id: true },
    })
    return { id: row.id, created: true }
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      const existing = await prisma.agentTurn.findUnique({
        where: {
          spaceId_channelId_messageTs: {
            spaceId: i.spaceId,
            channelId: i.channelId,
            messageTs: i.messageTs,
          },
        },
        select: { id: true },
      })
      if (existing) return { id: existing.id, created: false }
    }
    throw e
  }
}

export const lockThread = (tx: Prisma.TransactionClient, k: ThreadKey) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`agent-turn:${k.spaceId}:${k.channelId}:${k.threadTs}`}))`

/** 잠금 없이 읽은 jobId 가 있으면 트랜잭션 첫 문장으로 Job 을 잠근다(잠금 순서 1 → 2 → 3). */
const jobIdOf = async (turnId: string) =>
  (await prisma.agentTurn.findUnique({ where: { id: turnId }, select: { jobId: true } }))?.jobId ??
  null

/** 기한 지난 QUEUED/RUNNING 하나를 FAILED+답글 대기로 바꾼다. 이미 바뀌었으면 false. 턴에 Job 이 있으면 먼저 Job 을 잠근다. */
export async function expireOne(tx: Prisma.TransactionClient, id: string, now: Date) {
  const jobId = (await tx.agentTurn.findUnique({ where: { id }, select: { jobId: true } }))?.jobId
  if (jobId) await lockJob(tx, jobId)
  const { count } = await tx.agentTurn.updateMany({
    where: { id, status: { in: ['QUEUED', 'RUNNING'] }, deadlineAt: { lt: now } },
    data: {
      status: 'FAILED',
      error: 'deadline exceeded',
      finishedAt: now,
      replyStatus: 'PENDING',
      replyText: TURN_TIMEOUT_NOTICE,
    },
  })
  if (count !== 1) return false
  await revokeTurnCredential(id, tx)
  if (jobId) await setJobStatus(tx, jobId, 'FAILED')
  return true
}

/**
 * 스레드 잠금 안에서 하나만 시작한다: (Job 잠금 →) 기한 지난 것 정리 → RUNNING 없음·맨 앞 QUEUED 확인 → RUNNING 전환 → 자격 발급.
 * 자격 발급까지 한 트랜잭션이라 취소(같은 스레드 잠금)와 직렬이다. 발급이 실패하면 전체가 롤백돼 턴은 QUEUED 로 남고,
 * 반복 실패는 기한 정리(reapExpired)가 FAILED 로 닫는다. 잠금 순서: 0 스레드 → 1 Job → 2 턴 → 3 자격.
 */
async function claimTurn(turnId: string, claimedBy?: string, lane?: LaneClaim) {
  const head = await prisma.agentTurn.findUnique({
    where: { id: turnId },
    select: { spaceId: true, channelId: true, threadTs: true, jobId: true },
  })
  if (!head) return null
  const { jobId, ...key } = head
  try {
    return await claimInTx(turnId, key, jobId, claimedBy, lane)
  } catch (e) {
    if (!(e instanceof CredentialIssueError)) throw e
    // 자격 발급 실패 — 트랜잭션이 롤백돼 턴은 QUEUED 로 남는다(반복되면 기한 정리가 닫는다).
    const c = e.cause as { code?: unknown; meta?: { code?: unknown }; message?: unknown } | null
    console.error(
      `[agent-turns] 자격 발급 실패(롤백) turnId=${turnId} code=${String(c?.code)} metaCode=${String(c?.meta?.code)}:`,
      String(c?.message ?? e.cause)
    )
    return null
  }
}

/** Hermes claim 이 칸 잠금 아래에서 claimInTx 를 부를 때 넘기는 칸 정보. */
type LaneClaim = { agentId: string; tokenId: string; lane: HermesLane }

const claimInTx = (
  turnId: string,
  key: ThreadKey,
  jobId: string | null,
  claimedBy?: string,
  lane?: LaneClaim
) =>
  withTxRetry(() =>
    prisma.$transaction(async (tx): Promise<StartedTurn | null> => {
      // 잠금 순서: (에이전트 → 칸) → 스레드 → Job → 턴 → 자격. 칸이 막혀 있으면 아무것도 바꾸지 않는다.
      if (lane && !(await enterLane(tx, lane))) return null
      await lockThread(tx, key)
      const job = jobId ? await lockJob(tx, jobId) : null
      // 종료된(DONE/FAILED/CANCELED) Job 의 턴은 시작하지 않는다(취소가 턴을 FAILED 로 바꿨거나 곧 바꾼다).
      if (jobId && (!job || TERMINAL_JOB_STATUSES.includes(job.status))) return null
      const now = new Date()
      const expired = await tx.agentTurn.findMany({
        where: { ...key, status: { in: ['QUEUED', 'RUNNING'] }, deadlineAt: { lt: now } },
        select: { id: true },
      })
      // 같은 스레드의 다른 Job 을 잠그지만 안전하다: 여러 Job 을 잠그는 경로는 모두 스레드 advisory lock 을 먼저 잡아 직렬이다.
      for (const e of expired) await expireOne(tx, e.id, now)
      const turn = await tx.agentTurn.findUnique({ where: { id: turnId } })
      if (!turn || turn.status !== 'QUEUED') return null
      // 칸의 신뢰 등급과 다른 턴은 배정하지 않는다(trusted 칸 = untrustedContext false).
      if (lane && lane.lane !== 'all' && turn.untrustedContext !== (lane.lane === 'untrusted'))
        return null
      if (
        await tx.agentTurn.findFirst({ where: { ...key, status: 'RUNNING' }, select: { id: true } })
      )
        return null
      const first = await tx.agentTurn.findFirst({
        where: { ...key, status: 'QUEUED' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true },
      })
      if (first?.id !== turnId) return null
      const executor = turn.executor as ExecutorKind
      const deadlineAt = new Date(now.getTime() + RUNNING_TTL_MS[executor])
      // 조건부 전환: reapExpired 등이 먼저 FAILED 로 바꿨다면 덮어쓰지 않는다.
      const { count } = await tx.agentTurn.updateMany({
        where: { id: turnId, status: 'QUEUED' },
        data: {
          status: 'RUNNING',
          startedAt: now,
          deadlineAt,
          ...(claimedBy ? { claimedBy } : {}),
        },
      })
      if (count !== 1) return null
      if (lane) await markLaneBusy(tx, lane, turnId)
      if (jobId) await setJobStatus(tx, jobId, 'RUNNING')
      const cred = await issueTurnCredential(
        { id: turn.id, agentId: turn.agentId, deadlineAt },
        tx
      ).catch((e) => {
        // 교착·직렬화 실패는 withTxRetry 가 다시 시도하게 그대로 둔다.
        throw isRetryableTxError(e) ? e : new CredentialIssueError(e)
      })
      return {
        id: turn.id,
        spaceId: turn.spaceId,
        agentId: turn.agentId,
        executor,
        channelId: turn.channelId,
        threadTs: turn.threadTs,
        workId: turn.workId,
        requesterUserId: turn.requesterUserId,
        requesterSlackUserId: turn.requesterSlackUserId,
        input: turn.input as unknown as TurnInput,
        untrustedContext: turn.untrustedContext,
        credentialId: cred.credentialId,
        credential: cred.token,
        deadlineAt,
        jobId: turn.jobId,
      }
    })
  )

export const startTurn = (turnId: string): Promise<StartedTurn | null> => claimTurn(turnId)

/**
 * 턴을 DONE/FAILED 로 닫는다. 턴에 Job 이 있으면 Job 을 먼저 잠그고(1 → 2 → 3) 같은 트랜잭션에서 Job 도 닫는다.
 * onFinished 는 전이가 실제로 성공했을 때만 같은 트랜잭션 안에서 불린다(대화 기록처럼 DONE 과 함께 커밋돼야 하는 쓰기용).
 * 이때는 스레드 잠금을 먼저 잡는다(0 → 1 → 2). onFinished 가 던지면 전이 전체가 롤백되고 예외가 전파된다.
 * 재시도(withTxRetry)될 수 있으므로 onFinished 는 멱등이어야 한다(롤백된 시도의 쓰기는 남지 않는다).
 */
export async function finishTurn(
  turnId: string,
  r: ExecutorResult,
  replyText: string,
  onFinished?: (tx: Prisma.TransactionClient) => Promise<void>
): Promise<boolean> {
  const jobId = await jobIdOf(turnId)
  const threadKey = onFinished
    ? await prisma.agentTurn.findUnique({
        where: { id: turnId },
        select: { spaceId: true, channelId: true, threadTs: true },
      })
    : null
  return withTxRetry(() =>
    prisma.$transaction(async (tx) => {
      if (threadKey) await lockThread(tx, threadKey)
      if (jobId) await lockJob(tx, jobId)
      const { count } = await tx.agentTurn.updateMany({
        where: { id: turnId, status: 'RUNNING' },
        data: {
          status: r.ok ? 'DONE' : 'FAILED',
          resultText: r.ok ? r.text : null,
          error: r.ok ? null : r.error,
          finishedAt: new Date(),
          replyStatus: 'PENDING',
          replyText,
        },
      })
      if (count !== 1) return false
      await revokeTurnCredential(turnId, tx)
      if (jobId) await setJobStatus(tx, jobId, r.ok ? 'DONE' : 'FAILED')
      await onFinished?.(tx)
      return true
    })
  )
}

const oldestQueued = (k: ThreadKey) =>
  prisma.agentTurn.findFirst({
    where: { ...k, status: 'QUEUED' },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, executor: true },
  })

export async function drainThread(
  key: ThreadKey,
  deadline: Deadline,
  runWorkdeck: (t: StartedTurn) => Promise<void>
): Promise<void> {
  const k = { spaceId: key.spaceId, channelId: key.channelId, threadTs: key.threadTs }
  while (remainingMs(deadline) > RUNNING_TTL_MS.workdeck) {
    const next = await oldestQueued(k)
    if (!next || next.executor !== 'workdeck') return
    const started = await startTurn(next.id)
    if (!started) return
    try {
      await runWorkdeck(started)
    } catch (e) {
      const failed: ExecutorResult = { ok: false, error: String(e) }
      await finishTurn(started.id, failed, replyTextFor(failed)) // 이미 끝났다면 false — 무시
    }
  }
}

/**
 * 같은 스레드 규칙(RUNNING 없음·맨 앞 QUEUED)을 claimTurn 과 공유한다. 스레드별 advisory lock 이
 * 연결기 두 개의 동시 claim 을 직렬화하므로 FOR UPDATE SKIP LOCKED 보다 규칙을 한 곳에 둘 수 있다.
 */
export async function claimHermesTurn(
  agentId: string,
  workerId: string,
  tokenId: string
): Promise<StartedTurn | null> {
  // 잠금 없는 사전 판정(후보 조회·막힌 칸 조기 반환용). 실제 판정은 claimInTx 가 에이전트 잠금 아래에서 다시 한다.
  const lane = await resolveLane(prisma, agentId, tokenId)
  if (!(await laneIsFree(agentId, lane))) return null
  const laneCond =
    lane === 'all' ? Prisma.empty : Prisma.sql`AND t."untrustedContext" = ${lane === 'untrusted'}`
  const now = new Date()
  // 스레드마다 맨 앞 QUEUED 만, RUNNING 이 있는 스레드는 건너뛴다(스레드 하나가 줄을 막지 않게).
  const candidates = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM (
      SELECT DISTINCT ON ("spaceId", "channelId", "threadTs") id, "createdAt"
      FROM "AgentTurn" t
      WHERE t."agentId" = ${agentId} AND t.executor = 'hermes' AND t.status = 'QUEUED'
        AND t."deadlineAt" > ${now} ${laneCond}
        AND NOT EXISTS (
          SELECT 1 FROM "AgentTurn" r WHERE r.status = 'RUNNING' AND r."spaceId" = t."spaceId"
            AND r."channelId" = t."channelId" AND r."threadTs" = t."threadTs")
      ORDER BY "spaceId", "channelId", "threadTs", "createdAt", id
    ) q ORDER BY "createdAt" LIMIT 20`
  for (const c of candidates) {
    const t = await claimTurn(c.id, workerId, { agentId, tokenId, lane })
    if (t) return t
  }
  return null
}

export async function reapExpired(deadline: Deadline, limit = 50): Promise<ReapedTurn[]> {
  const now = new Date()
  const rows = await prisma.agentTurn.findMany({
    where: { status: { in: ['QUEUED', 'RUNNING'] }, deadlineAt: { lt: now } },
    orderBy: { deadlineAt: 'asc' },
    take: limit,
    select: { id: true, spaceId: true, agentId: true, channelId: true, threadTs: true },
  })
  const reaped: ReapedTurn[] = []
  for (const r of rows) {
    if (remainingMs(deadline) <= 0) break
    const done = await withTxRetry(() =>
      prisma.$transaction(async (tx) => {
        await lockThread(tx, r) // claimTurn 과 같은 잠금 규율
        return expireOne(tx, r.id, now)
      })
    )
    if (done) reaped.push({ ...r, replyText: TURN_TIMEOUT_NOTICE })
  }
  return reaped
}

export async function stalledThreads(
  limit = 50
): Promise<Array<ThreadKey & { oldestQueuedAt: Date }>> {
  return prisma.$queryRaw`
    SELECT "spaceId", "channelId", "threadTs", "createdAt" AS "oldestQueuedAt" FROM (
      SELECT DISTINCT ON ("spaceId", "channelId", "threadTs") *
      FROM "AgentTurn" t
      WHERE status = 'QUEUED' AND NOT EXISTS (
        SELECT 1 FROM "AgentTurn" r WHERE r.status = 'RUNNING' AND r."spaceId" = t."spaceId"
          AND r."channelId" = t."channelId" AND r."threadTs" = t."threadTs")
      ORDER BY "spaceId", "channelId", "threadTs", "createdAt", id
    ) q WHERE executor = 'workdeck' ORDER BY "createdAt" LIMIT ${limit}`
}

export const TURN_RETENTION_MS = 30 * 24 * 3600_000

/**
 * 정리해도 되는 종료 작업: 끝난 지 30일이 지났고, 그 작업 자격('turn:<credId>')으로 만든 제안 중
 * 아직 끝나지 않은 것(APPROVED, 또는 만료 전 PENDING)이 없을 때. 작업 삭제는 자격을 Cascade 로 지우고
 * 승인 시점 재확인(actorTokenId)을 불가능하게 하므로 그 전에는 남긴다.
 */
export async function purgeableTurnIds(now: Date, limit = 500): Promise<string[]> {
  const cutoff = new Date(now.getTime() - TURN_RETENTION_MS)
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT t.id FROM "AgentTurn" t
    WHERE t.status IN ('DONE', 'FAILED') AND t."finishedAt" < ${cutoff}
      AND t."replyStatus" <> 'NEEDS_REVIEW' -- 사람 확인 대기 기록은 남긴다
      AND NOT EXISTS (
        SELECT 1 FROM "AgentTurnCredential" c
        JOIN "AgentPendingAction" a ON a."actorTokenId" = 'turn:' || c.id
        WHERE c."turnId" = t.id
          AND (a.status::text = 'APPROVED' OR (a.status::text = 'PENDING' AND a."expiresAt" > ${now})))
    ORDER BY t."finishedAt" LIMIT ${limit}`
  return rows.map((r) => r.id)
}
