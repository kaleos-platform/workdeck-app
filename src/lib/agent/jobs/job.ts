import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { withTxRetry } from '@/lib/concurrency'
import { revokeTurnCredential } from '@/lib/agent/identity/turn-credential'
import { lockThread, newTurnData, type NewTurnInput } from '@/lib/agent/turns/queue'
import { enforceOn, reserveInTx } from '@/lib/agent/billing/credit-ledger'
import { resolveModel } from '@/lib/agent/llm/model'
import { lockJob, setJobStatus, TERMINAL_JOB_STATUSES } from './state'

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

const keyOf = (i: NewTurnInput) => ({
  spaceId: i.spaceId,
  channelId: i.channelId,
  messageTs: i.messageTs,
})

/** 같은 메시지로 이미 만들어진 턴을 찾는다(Job 이 없는 턴이면 플래그 켜기 전 수신). */
async function findExisting(i: NewTurnInput): Promise<Existing | null> {
  const key = keyOf(i)
  const turn = await prisma.agentTurn.findUnique({
    where: { spaceId_channelId_messageTs: key },
    select: { id: true, jobId: true },
  })
  return turn
}

/**
 * Job 과 첫 턴을 한 트랜잭션에서 만든다(Job 만 있고 턴이 없는 상태가 생기지 않는다). 같은 메시지면 기존 것을 돌려준다.
 * 인터랙티브 트랜잭션 안의 P2002 는 트랜잭션을 깨므로 안에서 잡지 않고, 밖에서 재조회한다.
 * 잠금 순서: 0(스레드) → 1(Job) → 5(크레딧 칸 예약) → 2(새 턴 행) — cancelJob 과 같다. 강제 모드에서 예약이 거부되면
 * AgentCreditExceededError 로 전체가 롤백되어 Job·턴이 없다(호출자가 사용자에게 알린다).
 * 고아 Job 이 이미 종료(DONE/FAILED/CANCELED)면 턴을 만들지 않고 id:null 을 돌려준다(실행될 것이 없다).
 */
export async function createJobWithTurn(
  i: NewTurnInput
): Promise<{ id: string | null; jobId: string | null; created: boolean }> {
  const existing = await findExisting(i)
  if (existing) return { ...existing, created: false }
  const key = keyOf(i)
  try {
    return await prisma.$transaction(async (tx) => {
      // 취소와 직렬화하려고 스레드 잠금을 먼저 잡는다(고아 복구 턴이 종료된 Job 밑에 QUEUED 로 남지 않게).
      await lockThread(tx, i)
      // 턴 없이 남은 Job(고아)이 있으면 그 아래에 턴을 만들어 복구한다(없으면 영구 P2002 가 된다).
      const orphan = await tx.agentJob.findUnique({
        where: { spaceId_channelId_messageTs: key },
        select: { id: true, creditYearMonth: true },
      })
      if (orphan) {
        const locked = await lockJob(tx, orphan.id)
        if (!locked || TERMINAL_JOB_STATUSES.includes(locked.status))
          return { id: null, jobId: orphan.id, created: false }
      }
      const job =
        orphan ??
        (await tx.agentJob.create({
          data: {
            spaceId: i.spaceId,
            requesterUserId: i.requesterUserId,
            channelId: i.channelId,
            threadTs: i.threadTs,
            messageTs: i.messageTs,
            assignedAgentId: i.agentId,
            cardDirtyAt: new Date(), // 첫 카드 게시가 필요하다
          },
          select: { id: true },
        }))
      if (!orphan || orphan.creditYearMonth === null) {
        // 예약 흔적이 없는 고아 Job 도 여기서 예약한다(멱등 키 job:<id>:reserve).
        // 가격표 확인용 모델은 강제 모드에서만 필요하다(그림자 모드는 가격이 없어도 기록만 한다).
        const model = enforceOn()
          ? resolveModel(
              (
                await tx.spaceAgent.findUnique({
                  where: { id: i.agentId },
                  select: { model: true },
                })
              )?.model
            )
          : ''
        await reserveInTx(tx, { jobId: job.id, spaceId: i.spaceId, model })
      }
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
 * 성공하면 이 취소로 닫힌 턴 id 목록(답글을 바로 보내도록), 이미 종료된 Job 이면 false. 사람이 이미 승인한 외부 쓰기는 되돌리거나 멈추지 않는다.
 */
export async function cancelJob(jobId: string, byUserId: string): Promise<string[] | false> {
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
      const flipped: string[] = []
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
        if (count === 1) {
          flipped.push(t.id)
          await revokeTurnCredential(t.id, tx)
        }
      }
      return flipped
    })
  )
}
