import { Prisma } from '@/generated/prisma/client'

export type JobStatus = 'QUEUED' | 'RUNNING' | 'DONE' | 'FAILED' | 'CANCELED'
export const TERMINAL_JOB_STATUSES: readonly JobStatus[] = ['DONE', 'FAILED', 'CANCELED']

/** 잠금 순서 1단계 — Job 행을 FOR UPDATE 로 잠그고 상태를 돌려준다(없으면 null). */
export async function lockJob(
  tx: Prisma.TransactionClient,
  jobId: string
): Promise<{ status: JobStatus } | null> {
  const rows = await tx.$queryRaw<Array<{ status: JobStatus }>>`
    SELECT "status" FROM "AgentJob" WHERE "id" = ${jobId} FOR UPDATE`
  return rows[0] ?? null
}

/**
 * 조건부 전이: 종료 상태는 다시 바꾸지 않고 같은 상태로의 전이도 무시한다. 바뀌면 stateVersion+1 과
 * cardDirtyAt(없을 때만)을 쓰고, 종료 상태면 finishedAt 도 쓴다. 바뀌었으면 true.
 */
export async function setJobStatus(
  tx: Prisma.TransactionClient,
  jobId: string,
  status: JobStatus,
  opts: { canceledById?: string } = {}
): Promise<boolean> {
  const now = new Date()
  const terminal = TERMINAL_JOB_STATUSES.includes(status)
  const n = await tx.$executeRaw`
    UPDATE "AgentJob" SET
      "status" = ${status},
      "stateVersion" = "stateVersion" + 1,
      "cardDirtyAt" = COALESCE("cardDirtyAt", ${now}),
      "finishedAt" = ${terminal ? now : null},
      "canceledById" = COALESCE(${opts.canceledById ?? null}, "canceledById")
    WHERE "id" = ${jobId} AND "status" NOT IN ('DONE', 'FAILED', 'CANCELED') AND "status" <> ${status}`
  return n === 1
}

/**
 * 이 작업(workId)이 Job 턴의 것이면 카드를 다시 그리도록 표시한다(최선 노력 — 실패해도 reconcileJobCards 가 맞춘다).
 * 호출처가 이미 쓰는 전역 prisma 를 쓰므로 트랜잭션 안에서 부르지 않는다.
 */
export async function touchJobCardByWorkId(
  client: Pick<Prisma.TransactionClient, '$executeRaw'>,
  workId: string
): Promise<void> {
  const now = new Date()
  await client.$executeRaw`
    UPDATE "AgentJob" j SET "stateVersion" = j."stateVersion" + 1,
      "cardDirtyAt" = COALESCE(j."cardDirtyAt", ${now})
    FROM "AgentTurn" t
    WHERE t."workId" = ${workId} AND t."jobId" = j."id" AND j."cardStatus" <> 'FAILED'`
}
