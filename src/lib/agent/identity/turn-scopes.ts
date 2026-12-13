import type { Role } from '@/lib/auth/roles'
import { prisma } from '@/lib/prisma'
import { parseStoredScopes, roleCeiling, roleCeilingEnabled, type Scope } from './principal'

// 도구 관문(run-tool)이 가볍게 가져다 쓰도록 worker-auth 등 무거운 의존이 없는 모듈로 분리했다.

/** 신뢰할 수 없는 맥락의 작업은 비밀값(secret:*) scope 를 받지 않는다. */
export function turnScopes(scopes: Scope[], untrusted: boolean): Scope[] {
  return untrusted ? scopes.filter((s) => !s.startsWith('secret:')) : scopes
}

/**
 * 작업 scope = 에이전트 scope(신뢰 판정 반영) ∩ 요청자 역할 상한.
 * 역할 상한 플래그(AGENT_ROLE_CEILING)가 꺼져 있으면 역할 교차를 하지 않는다. 켜졌는데 role 이 null(구성원 아님)이면 빈 배열이다.
 */
export function turnScopesFor(a: {
  agentScopes: Scope[]
  untrusted: boolean
  requesterRole: Role | null
}): Scope[] {
  const base = turnScopes(a.agentScopes, a.untrusted)
  if (!roleCeilingEnabled()) return base
  if (!a.requesterRole) return []
  const ceiling = roleCeiling(a.requesterRole)
  return base.filter((s) => ceiling.includes(s))
}

/**
 * 도구 호출마다 부르는 재검증 — 호출 시점의 턴·에이전트·요청자 역할로 scope 를 다시 계산한다.
 * 턴이 RUNNING 이 아니거나 기한이 지났거나, 에이전트가 ACTIVE 가 아니거나, 요청자가 구성원이 아니거나, Job 이 취소됐으면 null(거부).
 * 쿼리 한 번(턴 + 에이전트 + 요청자 SpaceMember + Job)으로 읽는다. Job 이 CANCELED 면 거부한다(I1).
 */
export async function revalidateTurnScopes(
  turnId: string,
  now = new Date()
): Promise<Scope[] | null> {
  const rows = await prisma.$queryRaw<
    Array<{
      status: string
      deadlineAt: Date
      untrustedContext: boolean
      agentStatus: string
      agentKind: string
      agentScopes: string[]
      role: string | null
      jobStatus: string | null
    }>
  >`
    SELECT t."status"::text AS "status", t."deadlineAt", t."untrustedContext",
           a."status"::text AS "agentStatus", a."kind"::text AS "agentKind", a."scopes" AS "agentScopes",
           m."role"::text AS "role", j."status" AS "jobStatus"
    FROM "AgentTurn" t
    JOIN "SpaceAgentIdentity" a ON a."id" = t."agentId" AND a."spaceId" = t."spaceId"
    LEFT JOIN "AgentJob" j ON j."id" = t."jobId"
    LEFT JOIN "SpaceMember" m ON m."spaceId" = t."spaceId" AND m."userId" = t."requesterUserId"
    WHERE t."id" = ${turnId}`
  const r = rows[0]
  if (!r || r.status !== 'RUNNING' || r.deadlineAt <= now) return null
  if (r.jobStatus === 'CANCELED') return null // Job 취소(I1)
  if (r.agentStatus !== 'ACTIVE' || r.agentKind !== 'agent') return null
  if (!r.role) return null
  return turnScopesFor({
    agentScopes: parseStoredScopes(r.agentScopes),
    untrusted: r.untrustedContext,
    requesterRole: r.role as Role,
  })
}
