import { prisma } from '@/lib/prisma'
import { customerEmailHash } from '@/lib/account/withdrawn'
import { lockSpacePurge } from '@/lib/billing/purge-lock'
import { DECK_CATALOG_DEFAULTS } from '@/lib/billing/catalog-defaults'
import { getSupabaseAdminClient } from '@/lib/supabase/admin'
import { writeAuditLog } from '@/lib/admin/auth'
import {
  checkUserDeletable,
  createDeletionJob,
  executeUserDeletion,
  type DeletionBlock,
  type ExecuteResult,
} from './delete-user'
import {
  WITHDRAWAL_GRACE_DAYS,
  WITHDRAWAL_REASONS,
  type WithdrawalReason,
} from './withdrawal-reasons'

/**
 * 회원 탈퇴(셀프 신청 → 30일 유예 → 운영자 건별 승인 삭제).
 * 계획: docs/superpowers/plans/2026-12-14-account-withdrawal.md 2단계.
 *
 * - 신청: 로그인 즉시 차단(User.withdrawalStatus + Supabase ban + 세션 폐기), 체험 중복 방지 해시 보관.
 * - 복구: 운영자가 어드민에서(고객은 cs@ 로 요청). ban 해제를 먼저 하고 상태를 되돌린다.
 * - 삭제: 30일 뒤 운영자 승인 → AccountDeletionJob(delete-user.ts) 실행.
 */

export { WITHDRAWAL_GRACE_DAYS, WITHDRAWAL_REASONS }
export type { WithdrawalReason }
const DAY_MS = 24 * 60 * 60 * 1000
const KEEP_HASH_MS = 3 * 365 * DAY_MS

export function isWithdrawalEnabled() {
  return process.env.ACCOUNT_WITHDRAWAL_ENABLED === '1'
}

export function purgeEligibleAt(withdrawnAt: Date) {
  return new Date(withdrawnAt.getTime() + WITHDRAWAL_GRACE_DAYS * DAY_MS)
}

/** 이 시각 이전에 신청한 WITHDRAWN 은 삭제 승인 가능 */
export function purgeDueBefore(now: Date) {
  return new Date(now.getTime() - WITHDRAWAL_GRACE_DAYS * DAY_MS)
}

type SpaceRef = { id: string; name: string }
export type PaidSpace = SpaceRef & { deckNames: string[]; periodEnd: Date | null; pending: boolean }

export type WithdrawalCheck =
  | { ok: true; deleteSpaces: SpaceRef[]; keepSpaces: SpaceRef[] }
  | { ok: false; reason: 'PAID'; paidSpaces: PaidSpace[] }
  | ({ ok: false } & DeletionBlock)

/**
 * 신청 화면용 판정 — 삭제될(solo) 공간에 유료 구독·처리 중 결제가 있으면 이용 기간 종료 뒤로 안내.
 * 신청 트랜잭션은 잠금 뒤 checkUserDeletable(billing) 로 다시 판정한다.
 */
export async function checkWithdrawable(userId: string): Promise<WithdrawalCheck> {
  const base = await checkUserDeletable(userId)
  if (!base.ok) return base
  const soloIds = base.soloSpaces.map((s) => s.id)
  const [subs, pending, keep] = await Promise.all([
    prisma.spaceSubscription.findMany({
      where: {
        spaceId: { in: soloIds },
        exemptFlag: false,
        status: { in: ['ACTIVE', 'PAST_DUE'] },
      },
      select: {
        spaceId: true,
        currentPeriodEnd: true,
        items: {
          where: {
            type: 'DECK',
            // 체험 중 구독 예약도 포함 — 유예 30일 안에 체험이 끝나면 탈퇴자 카드로 청구된다.
            status: { in: ['ACTIVE', 'CANCEL_AT_PERIOD_END'] },
          },
          select: { deckAppId: true },
        },
      },
    }),
    prisma.billingCharge.findMany({
      where: { spaceId: { in: soloIds }, status: 'PENDING' },
      select: { spaceId: true },
    }),
    prisma.spaceMember.findMany({
      where: { userId, spaceId: { notIn: soloIds } },
      select: { space: { select: { id: true, name: true } } },
    }),
  ])
  const pendingIds = new Set(pending.map((p) => p.spaceId))
  const paidSpaces: PaidSpace[] = base.soloSpaces.flatMap((space) => {
    const sub = subs.find((s) => s.spaceId === space.id && s.items.length > 0)
    if (!sub && !pendingIds.has(space.id)) return []
    return [
      {
        ...space,
        deckNames:
          sub?.items.map(
            (i) => DECK_CATALOG_DEFAULTS.find((d) => d.id === i.deckAppId)?.name ?? i.deckAppId
          ) ?? [],
        periodEnd: sub?.currentPeriodEnd ?? null,
        pending: pendingIds.has(space.id),
      },
    ]
  })
  if (paidSpaces.length > 0) return { ok: false, reason: 'PAID', paidSpaces }
  return { ok: true, deleteSpaces: base.soloSpaces, keepSpaces: keep.map((k) => k.space) }
}

export class WithdrawalError extends Error {
  constructor(
    readonly code: 'ALREADY' | 'NOT_WITHDRAWN' | 'NOT_DUE' | 'AUTH' | 'BLOCKED',
    readonly block?: DeletionBlock
  ) {
    super(code)
  }
}

/** 탈퇴 신청. 호출 전에 사용자 본인 확인(로그인·확인 문구·필요 시 2단계 인증)을 마친다. */
export async function requestWithdrawal(userId: string, reason: WithdrawalReason | null) {
  const now = new Date()
  const result = await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM "User" WHERE id = ${userId} FOR UPDATE`
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { email: true, withdrawalStatus: true },
      })
      if (!user) throw new WithdrawalError('BLOCKED', { reason: 'NOT_FOUND' })
      if (user.withdrawalStatus) throw new WithdrawalError('ALREADY')
      // 해시 키가 없으면 여기서 throw — 아무것도 바꾸지 않는다.
      const emailHash = customerEmailHash(user.email)

      const pre = await checkUserDeletable(userId, tx)
      if (!pre.ok) throw new WithdrawalError('BLOCKED', pre)
      // 결제 웹훅·청구와 같은 Space 잠금 + 미구독 데이터 파기와 같은 advisory 잠금 —
      // 신청 직전 승인된 파기라도 신청 뒤엔 OWNER_WITHDRAWING 으로 건너뛴다(data-purge 재판정).
      // 공동 소유 공간도 잠근다 — 공동 소유자 둘이 동시에 신청해 소유자 없는 공간이 남지 않게(id 순).
      const owned = await tx.spaceMember.findMany({
        where: { userId, role: 'OWNER' },
        select: { spaceId: true },
        orderBy: { spaceId: 'asc' },
      })
      const soloSet = new Set(pre.soloSpaces.map((s) => s.id))
      for (const { spaceId } of owned) {
        await tx.$executeRaw`SELECT 1 FROM "Space" WHERE id = ${spaceId} FOR UPDATE`
        if (soloSet.has(spaceId)) await lockSpacePurge(tx, spaceId)
      }
      const check = await checkUserDeletable(userId, tx, { billing: true, reservations: true })
      if (!check.ok) throw new WithdrawalError('BLOCKED', check)
      const soloIds = check.soloSpaces.map((s) => s.id)
      if (soloIds.join() !== pre.soloSpaces.map((s) => s.id).join())
        throw new WithdrawalError('BLOCKED', { reason: 'MEMBERSHIP_CHANGED' })

      // 체험 이력은 신청 시점에 고정 — 소유한 모든 공간(solo·공동)에서 체험을 시작한 업무.
      const trials = await tx.spaceDeckAccess.findMany({
        where: {
          trialEndsAt: { not: null },
          space: { members: { some: { userId, role: 'OWNER' } } },
        },
        select: { deckAppId: true },
      })
      await tx.withdrawnCustomer.create({
        data: {
          emailHash,
          trialDeckIds: [...new Set(trials.map((t) => t.deckAppId))],
          withdrawnAt: now,
          deleteAfter: new Date(now.getTime() + KEEP_HASH_MS),
        },
      })
      await tx.user.update({
        where: { id: userId },
        data: {
          withdrawalStatus: 'WITHDRAWN',
          withdrawnAt: now,
          withdrawalReason: reason,
          authBanSynced: false,
        },
      })
      // 삭제될 공간의 에이전트·워커 토큰은 신청 즉시 폐기(복구해도 되살리지 않는다 — 다시 발급).
      if (soloIds.length > 0) {
        // 유예 중 초대 수락으로 공간에 사람이 들어오면 데이터가 열리고 삭제도 막힌다.
        await tx.spaceInvitation.updateMany({
          where: { spaceId: { in: soloIds }, acceptedAt: null, revokedAt: null },
          data: { revokedAt: now },
        })
        await tx.workerToken.updateMany({
          where: { spaceId: { in: soloIds }, revokedAt: null },
          data: { revokedAt: now },
        })
        await tx.agentToken.updateMany({
          where: { agent: { spaceId: { in: soloIds } }, revokedAt: null },
          data: { revokedAt: now },
        })
      }
      return { email: user.email, deleteSpaces: check.soloSpaces }
    },
    { timeout: 20_000 }
  )
  // 커밋 뒤 실패는 탈퇴를 되돌리지 않는다 — authBanSynced=false 로 남아 cron 이 재시도.
  const authSynced = await syncAuthBan(userId).catch(() => false)
  return { ...result, withdrawnAt: now, purgeEligibleAt: purgeEligibleAt(now), authSynced }
}

/**
 * Supabase 로그인 차단(ban). 실패하면 authBanSynced=false 로 남아 cron 이 재시도한다.
 * 앱 차단은 User.withdrawalStatus 검사(getUser 등)로 이미 성립하므로 지연돼도 노출되지 않는다.
 */
export async function syncAuthBan(userId: string): Promise<boolean> {
  // app_metadata.withdrawn 은 미들웨어가 DB 조회 없이 미인증으로 보는 표시.
  const { error } = await getSupabaseAdminClient().auth.admin.updateUserById(userId, {
    ban_duration: '87600h',
    app_metadata: { withdrawn: true },
  })
  if (error) return false
  await prisma.user.updateMany({
    where: { id: userId, withdrawalStatus: { not: null } },
    data: { authBanSynced: true },
  })
  return true
}

/** cron: ban 이 반영되지 않은 탈퇴 계정 재시도. */
export async function retryPendingAuthBans(limit = 20) {
  const users = await prisma.user.findMany({
    where: { withdrawalStatus: { not: null }, authBanSynced: false },
    select: { id: true },
    take: limit,
  })
  let synced = 0
  for (const u of users) if (await syncAuthBan(u.id).catch(() => false)) synced++
  return { pending: users.length - synced }
}

/** 운영자 복구 — ban 해제가 먼저다(실패하면 아무것도 바꾸지 않는다). */
export async function restoreWithdrawal(userId: string, actorUserId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, withdrawalStatus: true, withdrawnAt: true },
  })
  if (!user || user.withdrawalStatus !== 'WITHDRAWN' || !user.withdrawnAt)
    throw new WithdrawalError('NOT_WITHDRAWN')
  // 해시 키 문제는 ban 을 풀기 전에 드러나야 한다(풀린 뒤 롤백되면 ban 없는 WITHDRAWN 이 남음).
  const emailHash = customerEmailHash(user.email)
  const auth = getSupabaseAdminClient().auth.admin
  const { error } = await auth.updateUserById(userId, {
    ban_duration: 'none',
    app_metadata: { withdrawn: null },
  })
  if (error) throw new WithdrawalError('AUTH')
  const restored = await prisma.$transaction(async (tx) => {
    const moved = await tx.user.updateMany({
      where: { id: userId, withdrawalStatus: 'WITHDRAWN' },
      data: {
        withdrawalStatus: null,
        withdrawnAt: null,
        withdrawalReason: null,
        authBanSynced: true,
      },
    })
    if (moved.count === 0) return false
    await tx.withdrawnCustomer.deleteMany({
      where: { emailHash, withdrawnAt: user.withdrawnAt! },
    })
    await writeAuditLog(
      actorUserId,
      'user.withdrawal.restore',
      'user',
      userId,
      { email: user.email },
      tx
    )
    return true
  })
  if (!restored) {
    // 그사이 삭제 승인(PURGING)됐다 — 풀었던 ban 을 다시 건다.
    // 다시 걸기 실패는 authBanSynced=false 로 남겨 cron 이 재시도한다.
    await prisma.user.updateMany({ where: { id: userId }, data: { authBanSynced: false } })
    await syncAuthBan(userId).catch(() => false)
    throw new WithdrawalError('NOT_WITHDRAWN')
  }
}

/** 운영자 삭제 승인 — 30일 지난 WITHDRAWN 만. 상태 전이와 작업 생성은 한 트랜잭션. */
export async function approveWithdrawalPurge(
  userId: string,
  actorUserId: string
): Promise<ExecuteResult> {
  const now = new Date()
  const jobId = await prisma.$transaction(async (tx) => {
    const moved = await tx.user.updateMany({
      where: {
        id: userId,
        withdrawalStatus: 'WITHDRAWN',
        withdrawnAt: { lte: purgeDueBefore(now) },
      },
      data: { withdrawalStatus: 'PURGING' },
    })
    if (moved.count === 0) throw new WithdrawalError('NOT_DUE')
    return (await createDeletionJob(userId, actorUserId, 'WITHDRAWAL', tx)).id
  })
  // 재검사에 막히면 executeUserDeletion 이 PURGING → WITHDRAWN 으로 되돌린다(cron 재시도 경로 포함).
  return executeUserDeletion(jobId)
}

/** cron(하루 1회): 삭제 승인 대기 건수 운영 알림 + 3년 지난 보관 해시 파기. */
export async function dailyWithdrawalHousekeeping(
  notify: (text: string) => Promise<unknown>,
  now = new Date()
) {
  const due = await prisma.user.count({
    where: {
      withdrawalStatus: 'WITHDRAWN',
      withdrawnAt: { lte: purgeDueBefore(now) },
    },
  })
  // 지난 하루 동안 막힌 삭제 작업·10회 넘게 재시도 중인 작업 — 운영자가 사유를 보고 처리해야 한다.
  const [blocked, stuck] = await Promise.all([
    prisma.accountDeletionJob.count({
      where: { stage: 'BLOCKED', updatedAt: { gte: new Date(now.getTime() - DAY_MS) } },
    }),
    prisma.accountDeletionJob.count({
      where: { stage: { in: ['APPROVED', 'DB_DONE', 'AUTH_DONE'] }, attempts: { gte: 10 } },
    }),
  ])
  const lines = [
    due > 0 &&
      `회원 탈퇴 삭제 승인 대기 ${due}건 — 어드민 사용자 목록에서 「탈퇴 상태: 삭제 가능」으로 확인하세요.`,
    blocked > 0 &&
      `계정 삭제가 막힌 작업 ${blocked}건(지난 24시간) — 사용자 상세에서 사유를 확인하고 다시 처리하세요.`,
    stuck > 0 && `계정 삭제 재시도가 10회를 넘은 작업 ${stuck}건 — 로그(deletion job stuck)를 확인하세요.`,
  ].filter(Boolean)
  if (lines.length > 0) await notify(lines.join('\n')).catch(() => undefined)
  const purged = await prisma.withdrawnCustomer.deleteMany({ where: { deleteAfter: { lt: now } } })
  return { due, blocked, stuck, purgedHashes: purged.count }
}
