/**
 * PATCH — 신뢰 계정: 이 구성원의 개인 에이전트(OAuth MCP)가 승인 없이 바로 실행할 수 있는 scope 를 바꾼다.
 * body { changes: { [scope]: boolean } } — true 는 지정, false 는 해제. 보내지 않은 키(화면 밖·레거시 포함)는 건드리지 않는다.
 * `secret:*` 는 지정할 수 없다. OWNER + MFA(aal2) 전용, MCP 도구는 두지 않는다. 변경과 감사 기록(AdminAuditLog)은 한 트랜잭션이다.
 * 대상 SpaceMember 행을 FOR UPDATE 로 잠가 바로 실행 게이트(execute.ts)와 직렬화하고, 잠근 최신 값에 변경분만 적용한다.
 * AdminAuditLog 는 이름과 달리 FK 없는 범용 변경 감사 테이블이라 Space 단위 감사 모델이 따로 없어 여기에 쓴다.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { errorResponse } from '@/lib/api-helpers'
import { requireAal2 } from '@/lib/auth/mfa'
import { requireSpaceOwner } from '@/lib/agent/identity/space-admin'
import { SCOPES } from '@/lib/agent/identity/principal'
import { hasAutoExecGrant } from '@/lib/agent/identity/auto-exec-scopes'

type Ctx = { params: Promise<{ spaceId: string; userId: string }> }
const GRANTABLE: readonly string[] = SCOPES.filter((s) => !s.startsWith('secret:'))
const bodySchema = z.object({ changes: z.record(z.string(), z.boolean()) })
const activeScopes = (grants: Record<string, unknown>) =>
  Object.keys(grants).filter((k) => hasAutoExecGrant(grants, k))

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { spaceId, userId } = await params
  const auth = await requireSpaceOwner(spaceId)
  if ('error' in auth) return auth.error
  const mfaError = await requireAal2({ ignoreUserFlag: true })
  if (mfaError) return mfaError
  const parsed = bodySchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return errorResponse('입력값이 올바르지 않습니다', 400)
  const changes = Object.entries(parsed.data.changes)
  if (changes.length === 0 || changes.some(([k]) => !GRANTABLE.includes(k)))
    return errorResponse('지정할 수 없는 scope 가 포함되어 있습니다', 400)

  const grantedAt = new Date().toISOString()

  const result = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string; autoExecGrants: unknown }>>`
      SELECT "id", "autoExecGrants" FROM "SpaceMember"
      WHERE "spaceId" = ${spaceId} AND "userId" = ${userId} FOR UPDATE`
    const target = rows[0]
    if (!target) return null
    const before = (
      typeof target.autoExecGrants === 'object' &&
      target.autoExecGrants !== null &&
      !Array.isArray(target.autoExecGrants)
        ? target.autoExecGrants
        : {}
    ) as Record<string, unknown>
    const next = { ...before }
    for (const [scope, on] of changes) {
      if (!on) delete next[scope]
      else if (!hasAutoExecGrant(before, scope)) next[scope] = { grantedBy: auth.userId, grantedAt }
    }
    const after = activeScopes(next)
    await tx.spaceMember.update({
      where: { id: target.id },
      data: { autoExecGrants: next as Prisma.InputJsonObject },
    })
    await tx.adminAuditLog.create({
      data: {
        actorUserId: auth.userId,
        action: 'space.member.auto_exec',
        targetType: 'SpaceMember',
        targetId: target.id,
        meta: {
          spaceId,
          userId,
          before: activeScopes(before),
          after,
        },
      },
    })
    return after
  })
  if (!result) return errorResponse('이 공간의 구성원이 아닙니다', 404)
  return NextResponse.json({ scopes: result }, { headers: { 'Cache-Control': 'no-store' } })
}
