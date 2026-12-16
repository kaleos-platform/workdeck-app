// GET /api/spaces/members — 현재 Space 구성원과 Slack 연결 상태·승인 한도(ADMIN 이상). Slack 수동 연결에 쓸 memberId 조회용.
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { assertRole, resolveRequestedSpaceContext } from '@/lib/api-helpers'
import { hasAutoExecGrant } from '@/lib/agent/actions/decision-policy'
import { AUTO_EXEC_SCOPES } from '@/lib/agent/identity/auto-exec-scopes'

export async function GET(req: NextRequest) {
  const ctx = await resolveRequestedSpaceContext(req.nextUrl.searchParams.get('spaceId'))
  if ('error' in ctx) return ctx.error
  const roleError = assertRole(ctx.role, 'ADMIN')
  if (roleError) return roleError

  const [members, space] = await Promise.all([
    prisma.spaceMember.findMany({
      where: { spaceId: ctx.space.id },
      select: {
        id: true,
        userId: true,
        role: true,
        slackUserId: true,
        autoExecGrants: true,
        user: { select: { email: true, name: true } },
      },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.space.findUnique({ where: { id: ctx.space.id }, select: { approvalLimitKrw: true } }),
  ])
  // 바로 실행 설정은 OWNER 에게만 — 원본 JSON(부여자·시각)은 내보내지 않고 유효한 scope 만 준다.
  const isOwner = ctx.role === 'OWNER'
  return NextResponse.json({
    spaceId: ctx.space.id,
    spaceName: ctx.space.name,
    myRole: ctx.role,
    members: members.map(({ autoExecGrants, ...m }) =>
      isOwner
        ? {
            ...m,
            autoExecScopes: AUTO_EXEC_SCOPES.map((s) => s.scope).filter((s) =>
              hasAutoExecGrant(autoExecGrants, s)
            ),
          }
        : m
    ),
    approvalLimitKrw: space?.approvalLimitKrw ?? null,
  })
}
