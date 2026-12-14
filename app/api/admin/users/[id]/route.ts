import { NextResponse } from 'next/server'
import { requireAdminPermission } from '@/lib/admin/auth'
import { errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { getVerifiedTotpUserIds } from '@/lib/admin/mfa-status'
import { getSupabaseAdminClient } from '@/lib/supabase/admin'
import {
  checkUserDeletable,
  createDeletionJob,
  executeUserDeletion,
} from '@/lib/account/delete-user'
import { purgeEligibleAt } from '@/lib/account/withdrawal'
import { blockedResponse } from '@/lib/admin/deletion-response'

// GET /api/admin/users/[id] — 사용자 상세 (Space 멤버십·설치 deck·구독상태·Supabase Auth 상태)
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminPermission('USERS')
  if (!auth.ok) return auth.response

  const { id } = await params

  const user = await prisma.user.findUnique({
    where: { id },
    select: {
      id: true,
      email: true,
      name: true,
      avatarUrl: true,
      createdAt: true,
      platformRole: true,
      mfaRequired: true,
      withdrawalStatus: true,
      withdrawnAt: true,
      withdrawalReason: true,
      spaceMemberships: {
        select: {
          role: true,
          createdAt: true,
          space: {
            select: {
              id: true,
              name: true,
              type: true,
              _count: { select: { members: true } },
              deckInstances: {
                where: { isActive: true },
                select: { deckAppId: true },
              },
              subscription: {
                select: {
                  status: true,
                  exemptFlag: true,
                  currentPeriodEnd: true,
                },
              },
            },
          },
        },
      },
    },
  })
  if (!user) return errorResponse('사용자를 찾을 수 없습니다', 404)

  let authInfo: { bannedUntil: string | null; lastSignInAt: string | null } | null = null
  const supabaseAdmin = getSupabaseAdminClient()
  const { data, error } = await supabaseAdmin.auth.admin.getUserById(id)
  if (!error && data?.user) {
    authInfo = {
      bannedUntil: (data.user as { banned_until?: string | null }).banned_until ?? null,
      lastSignInAt: data.user.last_sign_in_at ?? null,
    }
  }

  const totpIds = await getVerifiedTotpUserIds([id])

  return NextResponse.json({
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      avatarUrl: user.avatarUrl,
      createdAt: user.createdAt,
      isOperator: user.platformRole === 'OPERATOR',
      mfaRequired: user.mfaRequired,
      withdrawalStatus: user.withdrawalStatus,
      withdrawnAt: user.withdrawnAt,
      withdrawalReason: user.withdrawalReason,
      purgeEligibleAt: user.withdrawnAt ? purgeEligibleAt(user.withdrawnAt) : null,
      totpEnrolled: totpIds ? totpIds.has(id) : null,
      spaceMemberships: user.spaceMemberships.map((m) => ({
        spaceId: m.space.id,
        spaceName: m.space.name,
        spaceType: m.space.type,
        role: m.role,
        memberCount: m.space._count.members,
        joinedAt: m.createdAt,
        activeDeckAppIds: m.space.deckInstances.map((d) => d.deckAppId),
        subscription: m.space.subscription,
      })),
    },
    auth: authInfo,
  })
}

// DELETE /api/admin/users/[id] — 계정 삭제. 판정·실행은 src/lib/account/delete-user.ts (작업 원장 단계 실행)
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminPermission('USERS')
  if (!auth.ok) return auth.response

  const { id } = await params
  if (id === auth.user.id) {
    return errorResponse('본인 계정은 어드민에서 삭제할 수 없습니다', 400)
  }
  const target = await prisma.user.findUnique({ where: { id }, select: { email: true } })
  if (!target) return errorResponse('사용자를 찾을 수 없습니다', 404)

  // 빠른 사전 판정 — 막히면 작업을 만들지 않는다(실행 직전 트랜잭션 안에서 결제 상태까지 다시 판정).
  const pre = await checkUserDeletable(id)
  if (!pre.ok) return blockedResponse(pre)

  const job = await createDeletionJob(id, auth.user.id, 'ADMIN_DELETE')
  const result = await executeUserDeletion(job.id)
  if (result.status === 'BLOCKED') return blockedResponse(result.block)
  if (result.status === 'BUSY' || (result.status === 'PENDING' && result.stage === 'APPROVED')) {
    return errorResponse('삭제를 처리하지 못했습니다. 잠시 후 자동으로 다시 시도합니다.', 503, {
      jobId: job.id,
    })
  }

  if (result.status === 'PENDING') {
    // 로그인 계정·파일 정리는 cron 이 이어서 처리한다(감사 로그는 DB 삭제와 함께 기록됨).
    return NextResponse.json({
      ok: true,
      deletedSpaceIds: result.soloSpaceIds,
      cleanupPending: result.stage,
      message:
        '계정 데이터는 삭제했습니다. 로그인 계정·첨부 파일 정리는 자동으로 이어서 처리합니다.',
    })
  }
  return NextResponse.json({ ok: true, deletedSpaceIds: result.soloSpaceIds })
}
