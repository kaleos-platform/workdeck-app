/**
 * PUT — 신뢰 계정: 이 구성원의 개인 에이전트(OAuth MCP)가 승인 없이 바로 실행할 수 있는 scope 를 지정한다.
 * body { scopes: string[] } 가 기존 지정을 덮어쓴다(빈 배열 = 해제). `secret:*` 는 지정할 수 없다.
 * OWNER + MFA(aal2) 전용, MCP 도구는 두지 않는다. 변경과 감사 기록(AdminAuditLog)은 한 트랜잭션이다.
 * 대상 SpaceMember 행을 FOR UPDATE 로 잠가 바로 실행 게이트(execute.ts)와 직렬화한다.
 * AdminAuditLog 는 이름과 달리 FK 없는 범용 변경 감사 테이블이라 Space 단위 감사 모델이 따로 없어 여기에 쓴다.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { errorResponse } from '@/lib/api-helpers'
import { requireAal2 } from '@/lib/auth/mfa'
import { requireSpaceOwner } from '@/lib/agent/identity/space-admin'
import { SCOPES } from '@/lib/agent/identity/principal'

type Ctx = { params: Promise<{ spaceId: string; userId: string }> }
const bodySchema = z.object({ scopes: z.array(z.string()).max(SCOPES.length) })
const GRANTABLE: readonly string[] = SCOPES.filter((s) => !s.startsWith('secret:'))

export async function PUT(req: NextRequest, { params }: Ctx) {
  const { spaceId, userId } = await params
  const auth = await requireSpaceOwner(spaceId)
  if ('error' in auth) return auth.error
  const mfaError = await requireAal2({ ignoreUserFlag: true })
  if (mfaError) return mfaError
  const parsed = bodySchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return errorResponse('입력값이 올바르지 않습니다', 400)
  const scopes = [...new Set(parsed.data.scopes)]
  if (scopes.some((s) => !GRANTABLE.includes(s)))
    return errorResponse('지정할 수 없는 scope 가 포함되어 있습니다', 400)

  const grantedAt = new Date().toISOString()
  const grants = Object.fromEntries(scopes.map((s) => [s, { grantedBy: auth.userId, grantedAt }]))

  const done = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string; autoExecGrants: unknown }>>`
      SELECT "id", "autoExecGrants" FROM "SpaceMember"
      WHERE "spaceId" = ${spaceId} AND "userId" = ${userId} FOR UPDATE`
    const target = rows[0]
    if (!target) return false
    await tx.spaceMember.update({
      where: { id: target.id },
      data: { autoExecGrants: grants },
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
          before: Object.keys((target.autoExecGrants ?? {}) as object),
          after: scopes,
        },
      },
    })
    return true
  })
  if (!done) return errorResponse('이 공간의 구성원이 아닙니다', 404)
  return NextResponse.json({ scopes }, { headers: { 'Cache-Control': 'no-store' } })
}
