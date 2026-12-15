import { prisma } from '@/lib/prisma'
import { Prisma } from '@/generated/prisma/client'
import { isPurgeRunning } from '@/lib/billing/purge-lock'
import { removeFeedbackFiles } from '@/lib/feedback/storage'
import { sweepSpaceFiles } from '@/lib/hiring/purge'
import { listCleanupFiles } from '@/lib/hiring/cleanup-storage'
import { HIRING_ASSETS_BUCKET, HIRING_FILES_BUCKET } from '@/lib/hiring/storage'
import { writeAuditLog } from '@/lib/admin/auth'
import { getSupabaseAdminClient } from '@/lib/supabase/admin'

/**
 * 계정 삭제 공통 판정·실행. 어드민 삭제와 (2단계) 셀프 탈퇴 승인 삭제가 같은 경로를 쓴다.
 *
 * 실행은 AccountDeletionJob 원장 단계로 나뉜다:
 * APPROVED → (DB 트랜잭션·감사 로그) DB_DONE → (Supabase Auth 삭제) AUTH_DONE → (스토리지 정리) DONE.
 * 실행 직전 재검사에 걸리면 BLOCKED(종료). DB_DONE 이후 실패는 단계를 유지하고 cron 이 이어서 처리한다.
 */

type Db = Prisma.TransactionClient | typeof prisma
type SpaceRef = { id: string; name: string }

export type DeletionBlock =
  | { reason: 'NOT_FOUND' }
  | { reason: 'OPERATOR' }
  | { reason: 'SOLE_OWNER'; blockingSpaces: SpaceRef[] }
  | {
      reason: 'REORDER_PLAN'
      blockingReorderPlans: { id: string; spaceId: string; spaceName: string }[]
    }
  | { reason: 'BILLING'; blockingSpaces: SpaceRef[] }
  | { reason: 'MEMBERSHIP_CHANGED' }
  | { reason: 'FK'; fkField: string | null }

export type DeletableResult = { ok: true; soloSpaces: SpaceRef[] } | ({ ok: false } & DeletionBlock)

/**
 * 삭제 가능 여부. 결제 상태 판정(PENDING 결제·유료 구독·파기 실행 중)은 Space 잠금 안에서만 의미가 있어
 * `billing: true` 는 트랜잭션에서 solo Space 를 잠근 뒤에 쓴다.
 */
export async function checkUserDeletable(
  userId: string,
  db: Db = prisma,
  opts: { billing?: boolean; reservations?: boolean } = {}
): Promise<DeletableResult> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { platformRole: true } })
  if (!user) return { ok: false, reason: 'NOT_FOUND' }
  if (user.platformRole === 'OPERATOR') return { ok: false, reason: 'OPERATOR' }

  const memberships = await db.spaceMember.findMany({
    where: { userId },
    select: {
      role: true,
      space: { select: { id: true, name: true, _count: { select: { members: true } } } },
    },
  })

  // 유일 OWNER 이면서 멤버 2인 이상인 Space — 소유권 이양 필요
  const blockingSpaces: SpaceRef[] = []
  for (const m of memberships) {
    if (m.role !== 'OWNER' || m.space._count.members < 2) continue
    const otherOwners = await db.spaceMember.count({
      // 탈퇴 신청 중인 공동 소유자는 남는 소유자가 아니다(삭제 예정·로그인 불가).
      where: {
        spaceId: m.space.id,
        role: 'OWNER',
        userId: { not: userId },
        user: { withdrawalStatus: null },
      },
    })
    if (otherOwners === 0) blockingSpaces.push({ id: m.space.id, name: m.space.name })
  }
  if (blockingSpaces.length > 0) return { ok: false, reason: 'SOLE_OWNER', blockingSpaces }

  const soloSpaces = memberships
    .filter((m) => m.space._count.members === 1)
    .map((m) => ({ id: m.space.id, name: m.space.name }))
    .sort((a, b) => (a.id < b.id ? -1 : 1))
  const soloSpaceIds = soloSpaces.map((s) => s.id)

  // ReorderPlan.createdBy 는 onDelete: Restrict — 남는 Space 에 만든 발주 계획이 있으면 user.delete 가 실패한다.
  const plans = await db.reorderPlan.findMany({
    where: soloSpaceIds.length
      ? { createdById: userId, spaceId: { notIn: soloSpaceIds } }
      : { createdById: userId },
    select: { id: true, spaceId: true, space: { select: { name: true } } },
  })
  if (plans.length > 0)
    return {
      ok: false,
      reason: 'REORDER_PLAN',
      blockingReorderPlans: plans.map((p) => ({
        id: p.id,
        spaceId: p.spaceId,
        spaceName: p.space.name,
      })),
    }

  if (opts.billing) {
    const blocked: SpaceRef[] = []
    for (const space of soloSpaces) {
      const pending = await db.billingCharge.findFirst({
        where: { spaceId: space.id, status: 'PENDING' },
        select: { id: true },
      })
      // 체험 중 구독 예약(awaitingTrialEnd, 결제 전)은 즉시 삭제엔 유료가 아니다 — subscription-admin 과 같은 기준.
      // 탈퇴(reservations)는 공간이 30일 남아 체험 종료 때 청구되므로 예약도 막는다.
      const paidSub = await db.spaceSubscription.findFirst({
        where: {
          spaceId: space.id,
          exemptFlag: false,
          status: { in: ['ACTIVE', 'PAST_DUE'] },
          items: {
            some: {
              status: { in: ['ACTIVE', 'CANCEL_AT_PERIOD_END'] },
              ...(opts.reservations ? {} : { awaitingTrialEnd: false }),
            },
          },
        },
        select: { id: true },
      })
      const purging = await isPurgeRunning(db as Prisma.TransactionClient, space.id)
      if (pending || paidSub || purging) blocked.push(space)
    }
    if (blocked.length > 0) return { ok: false, reason: 'BILLING', blockingSpaces: blocked }
  }

  return { ok: true, soloSpaces }
}

const LEASE_MS = 5 * 60 * 1000

/** 승인된 삭제 작업 생성. 실행은 executeUserDeletion. */
export function createDeletionJob(
  userId: string,
  actorUserId: string,
  reason: 'ADMIN_DELETE' | 'WITHDRAWAL',
  db: Db = prisma
) {
  return db.accountDeletionJob.create({
    data: { userId, actorUserId, reason },
    select: { id: true },
  })
}

class Blocked extends Error {
  constructor(readonly block: DeletionBlock) {
    super(block.reason)
  }
}

export type ExecuteResult =
  | { status: 'DONE'; soloSpaceIds: string[] }
  | { status: 'PENDING'; stage: 'APPROVED' | 'DB_DONE' | 'AUTH_DONE'; soloSpaceIds: string[] }
  | { status: 'BLOCKED'; block: DeletionBlock }
  | { status: 'BUSY' } // 다른 실행이 lease 를 잡고 있음

class LeaseLost extends Error {}

/** 작업을 끝까지(또는 막히는 단계까지) 진행한다. 같은 작업을 여러 번 불러도 안전하다(lease claim). */
export async function executeUserDeletion(jobId: string): Promise<ExecuteResult> {
  const now = new Date()
  // 잡은 lease 시각이 소유 토큰 — 이후 갱신은 모두 이 값이 그대로일 때만 한다(만료 후 다른 실행이 잡았으면 0행).
  const lease = new Date(now.getTime() + LEASE_MS)
  const claimed = await prisma.accountDeletionJob.updateMany({
    where: {
      id: jobId,
      stage: { notIn: ['DONE', 'BLOCKED'] },
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
    },
    data: { leaseUntil: lease, attempts: { increment: 1 } },
  })
  const job = await prisma.accountDeletionJob.findUniqueOrThrow({ where: { id: jobId } })
  if (claimed.count === 0) {
    if (job.stage === 'DONE') return { status: 'DONE', soloSpaceIds: job.soloSpaceIds }
    if (job.stage === 'BLOCKED')
      return { status: 'BLOCKED', block: job.blockDetail as unknown as DeletionBlock }
    return { status: 'BUSY' }
  }

  let stage = job.stage
  let soloSpaceIds = job.soloSpaceIds
  const save = async (data: Prisma.AccountDeletionJobUpdateManyMutationInput) => {
    const r = await prisma.accountDeletionJob.updateMany({
      where: { id: jobId, leaseUntil: lease },
      data,
    })
    if (r.count === 0) throw new LeaseLost()
  }
  const pending = (message: string) =>
    save({ leaseUntil: null, lastError: message })
      .catch(() => undefined)
      .then(() => ({
        status: 'PENDING' as const,
        stage: stage as 'APPROVED' | 'DB_DONE' | 'AUTH_DONE',
        soloSpaceIds,
      }))

  if (stage === 'APPROVED') {
    try {
      const db = await deleteRows(job, lease)
      soloSpaceIds = db.soloSpaceIds
      stage = 'DB_DONE'
      if (db.feedbackLedger) await cleanupFeedbackFiles(db.feedbackLedger)
    } catch (e) {
      const block: DeletionBlock | null =
        e instanceof Blocked
          ? e.block
          : e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2003'
            ? { reason: 'FK', fkField: JSON.stringify(e.meta ?? null) }
            : null
      if (!block) return pending('db step failed')
      await save({
        stage: 'BLOCKED',
        blockReason: block.reason,
        blockDetail: block as unknown as Prisma.InputJsonValue,
        leaseUntil: null,
      }).catch(() => undefined)
      // 탈퇴 삭제가 막히면(승인 요청이든 cron 재시도든) 유예 상태로 되돌려 운영자가 사유를 보고 다시 처리한다.
      if (job.reason === 'WITHDRAWAL')
        await prisma.user
          .updateMany({
            where: { id: job.userId, withdrawalStatus: 'PURGING' },
            data: { withdrawalStatus: 'WITHDRAWN' },
          })
          .catch(() => undefined)
      return { status: 'BLOCKED', block }
    }
  }

  try {
    // 로그인 계정을 파일 정리보다 먼저 지운다 — 파일 정리가 밀려도 삭제된 사용자가 세션으로 계정을 되살리지 못하게.
    if (stage === 'DB_DONE') {
      const { error } = await getSupabaseAdminClient().auth.admin.deleteUser(job.userId)
      // 이미 없는 Auth 사용자는 성공으로 본다(이전 실행이 지운 뒤 응답이 유실된 경우).
      if (error && error.status !== 404) return pending('auth delete failed')
      await save({ stage: 'AUTH_DONE' })
      stage = 'AUTH_DONE'
    }

    if (stage === 'AUTH_DONE') {
      for (const spaceId of soloSpaceIds) {
        await sweepSpaceFiles(spaceId)
        // 다시 조회해 비었을 때만 완료 — 삭제 실패분은 파일 원장 cron 이 재시도하고, 이 작업도 다음 실행에서 다시 본다.
        for (const bucket of [HIRING_FILES_BUCKET, HIRING_ASSETS_BUCKET]) {
          if ((await listCleanupFiles(bucket, spaceId)).length > 0)
            return pending('storage files remain')
        }
      }
      await save({ stage: 'DONE', leaseUntil: null, lastError: null })
    }
  } catch (e) {
    if (e instanceof LeaseLost) return { status: 'BUSY' }
    return pending('cleanup step failed')
  }
  return { status: 'DONE', soloSpaceIds }
}

async function deleteRows(
  job: { id: string; userId: string; actorUserId: string; reason: string },
  lease: Date
) {
  const userId = job.userId
  return prisma.$transaction(
    async (tx) => {
      // 의견 제출(createMany+원장 삭제)과 경합해 첨부 경로를 놓치지 않도록 User·UserFeedback 을 먼저 잠근다.
      await tx.$executeRaw`SELECT 1 FROM "User" WHERE id = ${userId} FOR UPDATE`
      await tx.$executeRaw`SELECT 1 FROM "UserFeedback" WHERE "userId" = ${userId} FOR UPDATE`

      const pre = await checkUserDeletable(userId, tx)
      if (!pre.ok) throw new Blocked(pre)
      // 결제 웹훅·청구 생성과 같은 Space 행 잠금(id 순) 뒤 결제 상태까지 다시 판정한다.
      for (const space of pre.soloSpaces)
        await tx.$executeRaw`SELECT 1 FROM "Space" WHERE id = ${space.id} FOR UPDATE`
      const check = await checkUserDeletable(userId, tx, { billing: true })
      if (!check.ok) throw new Blocked(check)
      // 잠그기 전 판정 사이에 초대 수락 등으로 solo 구성이 바뀌었으면 남의 공간을 지우지 않는다.
      const ids = check.soloSpaces.map((s) => s.id)
      if (ids.join() !== pre.soloSpaces.map((s) => s.id).join())
        throw new Blocked({ reason: 'MEMBERSHIP_CHANGED' })

      // 의견 첨부 파일은 user.delete(Cascade)로 행이 사라지므로 경로를 삭제 원장에 먼저 남긴다.
      let feedbackLedger: { id: string; paths: string[] } | null = null
      const files = await tx.userFeedbackAttachment.findMany({
        where: { feedback: { userId }, deletedAt: null },
        select: { path: true, sizeBytes: true },
      })
      if (files.length > 0) {
        const paths = files.map((f) => f.path)
        const row = await tx.feedbackFileDeletion.create({
          data: { paths, bytes: files.reduce((n, f) => n + f.sizeBytes, 0) },
        })
        feedbackLedger = { id: row.id, paths }
      }

      const owner = await tx.user.findUnique({ where: { id: userId }, select: { email: true } })
      if (ids.length > 0) {
        // 결제 기록은 전자상거래법상 5년 보관 — Space 삭제 시 FK(SetNull)로 분리되므로 식별 스냅샷을 먼저 남긴다.
        const detachedAt = new Date()
        for (const space of check.soloSpaces) {
          await tx.billingCharge.updateMany({
            where: { spaceId: space.id },
            data: {
              detachedAt,
              spaceNameSnapshot: space.name,
              ownerEmailAtDetach: owner?.email ?? null,
            },
          })
        }
        // Space 를 Restrict 로 참조하는 채용 데이터는 지워질 Space 자신의 것이라 먼저 정리한다.
        await tx.hiringPostingPosition.deleteMany({ where: { spaceId: { in: ids } } })
        await tx.hiringMigrationRecord.deleteMany({ where: { spaceId: { in: ids } } })
        await tx.space.deleteMany({ where: { id: { in: ids } } })
      }
      await tx.user.delete({ where: { id: userId } })
      // lease 를 잃었으면(다른 실행이 잡음) 롤백한다.
      const moved = await tx.accountDeletionJob.updateMany({
        where: { id: job.id, leaseUntil: lease },
        data: { stage: 'DB_DONE', soloSpaceIds: ids },
      })
      if (moved.count === 0) throw new LeaseLost()
      // 감사 로그는 삭제와 같은 트랜잭션 — cron 이 이어 실행한 삭제도 빠짐없이 남는다.
      await writeAuditLog(
        job.actorUserId,
        'user.delete',
        'user',
        userId,
        { email: owner?.email ?? null, deletedSpaceIds: ids, jobId: job.id, reason: job.reason },
        tx
      )
      return { soloSpaceIds: ids, feedbackLedger }
    },
    { timeout: 30_000 }
  )
}

// commit 후 즉시 시도 — 실패하면 원장이 남아 의견 첨부 정리 cron 이 재시도한다.
async function cleanupFeedbackFiles(ledger: { id: string; paths: string[] }) {
  try {
    const { failed } = await removeFeedbackFiles(ledger.paths)
    if (failed.length === 0) await prisma.feedbackFileDeletion.delete({ where: { id: ledger.id } })
  } catch {
    console.error('[account] feedback file cleanup failed') // 경로는 로그에 남기지 않는다
  }
}

/** cron: DB 단계 이후 남은 작업(Auth·파일)과 실행 중 죽은 작업을 이어 처리한다. */
// cron(maxDuration 60s, 다른 정리 작업 뒤)에서 큰 공간 sweep 이 시간을 넘기지 않게 한 번에 1건만 처리한다.
export async function processDeletionJobs(limit = 1) {
  const now = new Date()
  const jobs = await prisma.accountDeletionJob.findMany({
    where: {
      OR: [
        { stage: { in: ['DB_DONE', 'AUTH_DONE'] } },
        // 갓 만든 작업은 요청 처리 중일 수 있어 건드리지 않는다
        { stage: 'APPROVED', createdAt: { lt: new Date(now.getTime() - LEASE_MS) } },
      ],
      AND: [{ OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] }],
    },
    orderBy: { updatedAt: 'asc' },
    take: limit,
    select: { id: true, attempts: true },
  })
  let done = 0
  let pending = 0
  for (const job of jobs) {
    const r = await executeUserDeletion(job.id).catch(() => null)
    if (r?.status === 'DONE') done++
    else pending++
    // 반복 실패는 로그 + 매일 운영 알림(dailyWithdrawalHousekeeping 의 재시도 10회 초과 건수).
    if (r?.status !== 'DONE' && job.attempts >= 10)
      console.error('[account] deletion job stuck', { jobId: job.id, attempts: job.attempts + 1 })
  }
  return { processed: jobs.length, done, pending }
}
