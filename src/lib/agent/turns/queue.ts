import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { issueTurnCredential, revokeTurnCredential } from '@/lib/agent/identity/turn-credential'
import { newWorkId } from '@/lib/agent/work-id'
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
}

export interface ReapedTurn {
  id: string
  spaceId: string
  agentId: string
  channelId: string
  threadTs: string
  replyText: string
}

type ThreadKey = { spaceId: string; channelId: string; threadTs: string }

export async function createTurn(i: {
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
}): Promise<{ id: string; created: boolean }> {
  try {
    const row = await prisma.agentTurn.create({
      data: {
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
      },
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

const lockThread = (tx: Prisma.TransactionClient, k: ThreadKey) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`agent-turn:${k.spaceId}:${k.channelId}:${k.threadTs}`}))`

/** 기한 지난 QUEUED/RUNNING 하나를 FAILED+답글 대기로 바꾼다. 이미 바뀌었으면 false. */
async function expireOne(tx: Prisma.TransactionClient, id: string, now: Date) {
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
  return true
}

/** 스레드 잠금 안에서 하나만 시작한다: 기한 지난 것 정리 → RUNNING 없음·맨 앞 QUEUED 확인 → RUNNING 전환. */
async function claimTurn(turnId: string, claimedBy?: string) {
  const head = await prisma.agentTurn.findUnique({
    where: { id: turnId },
    select: { spaceId: true, channelId: true, threadTs: true },
  })
  if (!head) return null
  const claimed = await prisma.$transaction(async (tx) => {
    await lockThread(tx, head)
    const now = new Date()
    const expired = await tx.agentTurn.findMany({
      where: { ...head, status: { in: ['QUEUED', 'RUNNING'] }, deadlineAt: { lt: now } },
      select: { id: true },
    })
    for (const e of expired) await expireOne(tx, e.id, now)
    const turn = await tx.agentTurn.findUnique({ where: { id: turnId } })
    if (!turn || turn.status !== 'QUEUED') return null
    if (
      await tx.agentTurn.findFirst({ where: { ...head, status: 'RUNNING' }, select: { id: true } })
    )
      return null
    const first = await tx.agentTurn.findFirst({
      where: { ...head, status: 'QUEUED' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    })
    if (first?.id !== turnId) return null
    const executor = turn.executor as ExecutorKind
    const deadlineAt = new Date(now.getTime() + RUNNING_TTL_MS[executor])
    await tx.agentTurn.update({
      where: { id: turnId },
      data: { status: 'RUNNING', startedAt: now, deadlineAt, ...(claimedBy ? { claimedBy } : {}) },
    })
    return { ...turn, executor, deadlineAt }
  })
  if (!claimed) return null
  try {
    const cred = await issueTurnCredential(claimed)
    return {
      id: claimed.id,
      spaceId: claimed.spaceId,
      agentId: claimed.agentId,
      executor: claimed.executor,
      channelId: claimed.channelId,
      threadTs: claimed.threadTs,
      workId: claimed.workId,
      requesterUserId: claimed.requesterUserId,
      requesterSlackUserId: claimed.requesterSlackUserId,
      input: claimed.input as unknown as TurnInput,
      untrustedContext: claimed.untrustedContext,
      credentialId: cred.credentialId,
      credential: cred.token,
      deadlineAt: claimed.deadlineAt,
    } satisfies StartedTurn
  } catch (e) {
    await finishTurn(
      turnId,
      { ok: false, error: `credential: ${String(e)}` },
      replyTextFor({ ok: false, error: '' })
    )
    return null
  }
}

export const startTurn = (turnId: string): Promise<StartedTurn | null> => claimTurn(turnId)

export async function finishTurn(
  turnId: string,
  r: ExecutorResult,
  replyText: string
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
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
    return true
  })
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
  workerId: string
): Promise<StartedTurn | null> {
  const candidates = await prisma.agentTurn.findMany({
    where: { agentId, executor: 'hermes', status: 'QUEUED', deadlineAt: { gt: new Date() } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true },
    take: 20,
  })
  for (const c of candidates) {
    const t = await claimTurn(c.id, workerId)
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
    if (await prisma.$transaction((tx) => expireOne(tx, r.id, now)))
      reaped.push({ ...r, replyText: TURN_TIMEOUT_NOTICE })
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
