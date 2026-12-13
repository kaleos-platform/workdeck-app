import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { withTxRetry } from '@/lib/concurrency'
import { revokeTurnCredential } from '@/lib/agent/identity/turn-credential'
import { lockThread, newTurnData, type NewTurnInput } from '@/lib/agent/turns/queue'
import { lockJob, setJobStatus } from './state'

export { setJobStatus } from './state'

export const CANCEL_REPLY = '요청자가 취소했습니다'

/** AGENT_JOBS_ENABLED=1 이고 Space 가 AGENT_JOBS_SPACE_IDS(쉼표 목록)에 있을 때만 새 메신저 턴이 Job 을 갖는다. */
export function jobsEnabledFor(spaceId: string): boolean {
  if (process.env.AGENT_JOBS_ENABLED !== '1') return false
  return (process.env.AGENT_JOBS_SPACE_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .includes(spaceId)
}

const isP2002 = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002'

type Existing = { id: string; jobId: string | null }

/** 같은 메시지로 이미 만들어진 Job·턴을 찾는다. Job 이 없고 턴만 있으면(플래그 켜기 전 수신) 그 턴을 돌려준다. */
async function findExisting(i: NewTurnInput): Promise<Existing | null> {
  const key = { spaceId: i.spaceId, channelId: i.channelId, messageTs: i.messageTs }
  const turn = await prisma.agentTurn.findUnique({
    where: { spaceId_channelId_messageTs: key },
    select: { id: true, jobId: true },
  })
  if (turn) return turn
  const job = await prisma.agentJob.findUnique({
    where: { spaceId_channelId_messageTs: key },
    select: { id: true, turns: { select: { id: true }, take: 1 } },
  })
  if (job?.turns[0]) return { id: job.turns[0].id, jobId: job.id }
  return null
}

/**
 * Job 과 첫 턴을 한 트랜잭션에서 만든다(Job 만 있고 턴이 없는 상태가 생기지 않는다). 같은 메시지면 기존 것을 돌려준다.
 * 인터랙티브 트랜잭션 안의 P2002 는 트랜잭션을 깨므로 안에서 잡지 않고, 밖에서 재조회한다.
 * 잠금 순서: 1(새 Job 행) → 2(새 턴 행). 크레딧 예약(Task 8)은 둘 사이에 들어간다.
 */
export async function createJobWithTurn(
  i: NewTurnInput
): Promise<{ id: string; jobId: string | null; created: boolean }> {
  const existing = await findExisting(i)
  if (existing) return { ...existing, created: false }
  try {
    return await prisma.$transaction(async (tx) => {
      const job = await tx.agentJob.create({
        data: {
          spaceId: i.spaceId,
          requesterUserId: i.requesterUserId,
          channelId: i.channelId,
          threadTs: i.threadTs,
          messageTs: i.messageTs,
          assignedAgentId: i.agentId,
        },
        select: { id: true },
      })
      const turn = await tx.agentTurn.create({
        data: { ...newTurnData(i), jobId: job.id },
        select: { id: true },
      })
      return { id: turn.id, jobId: job.id, created: true }
    })
  } catch (e) {
    if (isP2002(e)) {
      const again = await findExisting(i)
      if (again) return { ...again, created: false }
    }
    throw e
  }
}

/**
 * Job 취소. claim 과 같은 스레드 advisory lock 을 잡아 둘이 직렬이다(취소가 먼저면 claim 은 QUEUED 를 못 찾고,
 * claim 이 먼저면 취소가 방금 발급된 자격을 폐기한다). 잠금 순서 0 → 1(Job) → 2(턴) → 3(자격).
 * 이미 종료된 Job 이면 false. 사람이 이미 승인한 외부 쓰기는 되돌리거나 멈추지 않는다.
 */
export async function cancelJob(jobId: string, byUserId: string): Promise<boolean> {
  const job = await prisma.agentJob.findUnique({
    where: { id: jobId },
    select: { spaceId: true, channelId: true, threadTs: true },
  })
  if (!job) return false
  return withTxRetry(() =>
    prisma.$transaction(async (tx) => {
      await lockThread(tx, job)
      if (!(await lockJob(tx, jobId))) return false
      if (!(await setJobStatus(tx, jobId, 'CANCELED', { canceledById: byUserId }))) return false
      const turns = await tx.agentTurn.findMany({
        where: { jobId, status: { in: ['QUEUED', 'RUNNING'] } },
        select: { id: true },
      })
      for (const t of turns) {
        const { count } = await tx.agentTurn.updateMany({
          where: { id: t.id, status: { in: ['QUEUED', 'RUNNING'] } },
          data: {
            status: 'FAILED',
            error: 'canceled',
            finishedAt: new Date(),
            replyStatus: 'PENDING',
            replyText: CANCEL_REPLY,
          },
        })
        if (count === 1) await revokeTurnCredential(t.id, tx)
      }
      return true
    })
  )
}
