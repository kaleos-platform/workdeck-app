import { NextResponse } from 'next/server'
import { requireAdminPermission, writeAuditLog } from '@/lib/admin/auth'
import { errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { getVerifiedTotpUserIds } from '@/lib/admin/mfa-status'
import { getSupabaseAdminClient } from '@/lib/supabase/admin'
import {
  checkUserDeletable,
  createDeletionJob,
  executeUserDeletion,
  type DeletionBlock,
} from '@/lib/account/delete-user'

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

// 삭제 차단 사유 → 응답. 상세(blockingSpaces 등)는 화면이 그대로 보여준다.
function blockedResponse(block: DeletionBlock) {
  const { reason, ...detail } = block
  switch (reason) {
    case 'NOT_FOUND':
      return errorResponse('사용자를 찾을 수 없습니다', 404)
    case 'OPERATOR':
      return errorResponse(
        '운영자 계정은 어드민에서 변경할 수 없습니다. scripts/grant-operator.mjs로 권한을 회수한 뒤 처리하세요.',
        400
      )
    case 'SOLE_OWNER':
      return errorResponse(
        '이 사용자가 유일한 소유자(OWNER)인 Space가 있어 삭제할 수 없습니다. 먼저 소유권을 이양하세요.',
        400,
        detail
      )
    case 'REORDER_PLAN':
      return errorResponse(
        '이 사용자가 다른 Space에 남긴 발주 계획이 있어 삭제할 수 없습니다. 해당 발주 계획을 먼저 정리하거나 다른 담당자로 이관하세요.',
        400,
        detail
      )
    case 'BILLING':
      return errorResponse(
        '결제가 처리 중이거나 유료 구독이 남아 있는 Space가 있어 삭제할 수 없습니다. 결제 확정·구독 종료 후 다시 시도하세요.',
        409,
        detail
      )
    case 'MEMBERSHIP_CHANGED':
      return errorResponse(
        '삭제 중 Space 멤버 구성이 바뀌었습니다. 새로고침 후 다시 시도하세요.',
        409
      )
    case 'FK':
      return errorResponse(
        '알려지지 않은 참조 제약(FK)에 걸려 삭제할 수 없습니다. 해당 데이터를 먼저 정리하세요.',
        409,
        { prismaCode: 'P2003', ...detail }
      )
  }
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

  // DB 삭제 커밋 뒤 감사 로그 — actorUserId 는 FK 가 없어 대상 삭제 뒤에도 기록된다.
  await writeAuditLog(auth.user.id, 'user.delete', 'user', id, {
    email: target.email,
    deletedSpaceIds: result.soloSpaceIds,
    jobId: job.id,
  })

  if (result.status === 'PENDING') {
    // 파일·로그인 계정 정리는 cron 이 이어서 처리한다.
    return NextResponse.json({
      ok: true,
      deletedSpaceIds: result.soloSpaceIds,
      cleanupPending: result.stage,
      message:
        '계정 데이터는 삭제했습니다. 첨부 파일·로그인 계정 정리는 자동으로 이어서 처리합니다.',
    })
  }
  return NextResponse.json({ ok: true, deletedSpaceIds: result.soloSpaceIds })
}
