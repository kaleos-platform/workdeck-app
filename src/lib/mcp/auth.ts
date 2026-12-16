import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js'
import { prisma } from '@/lib/prisma'
import { AGENT_TOKEN_PREFIX, verifyAgentToken } from '@/lib/agent/identity/agent-token'
import { TURN_TOKEN_PREFIX, verifyTurnCredential } from '@/lib/agent/identity/turn-credential'
import { authenticateWorker, WORKER_TOKEN_PREFIX } from '@/lib/worker-auth'
import { parseStoredScopes, roleCeiling, type McpPrincipal } from '@/lib/agent/identity/principal'
import type { Role } from '@/lib/auth/roles'

// 쿠키 없는 stateless Supabase 클라이언트 — bearer 토큰 검증 전용.
// 세션/쿠키 저장을 끄고 순수 JWKS 검증에만 사용한다.
// 지연 생성(첫 호출 시): 모듈 로드 시점(빌드의 page-data 수집 포함)에는
// 환경변수가 없어 createClient가 "supabaseUrl is required"로 던지므로,
// storage.ts 패턴처럼 요청 시점에 캐시 생성한다.
let cached: SupabaseClient | null = null

function authClient(): SupabaseClient {
  if (cached) return cached
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !anonKey) throw new Error('Supabase 환경변수가 설정되지 않았습니다')
  cached = createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })
  return cached
}

// Claude Code·Hermes처럼 헤더를 보낼 수 있는 클라이언트가 Space를 고를 때 쓰는 헤더.
export const SPACE_HEADER = 'x-workdeck-space-id'

type Resolution = { ok: true; principal: McpPrincipal } | { ok: false; reason: string } | null

function allowedClientIds(): string[] {
  return (process.env.MCP_ALLOWED_CLIENT_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

function audIncludes(aud: unknown, expected: string): boolean {
  return Array.isArray(aud) ? aud.includes(expected) : aud === expected
}

/**
 * 구성원 OAuth 세션의 principal을 정한다. null = 401(계정 없음·허용 목록 밖).
 * { ok:false } = 인증은 됐지만 Space를 정할 수 없음 → 도구 호출 시 이유를 그대로 보여 준다
 * (401로 돌려주면 클라이언트가 OAuth 재로그인을 반복한다).
 */
export async function resolveUserPrincipal(
  userId: string,
  clientId: string,
  requestedSpaceId: string | null
): Promise<Resolution> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, withdrawalStatus: true },
  })
  // 탈퇴 신청 계정의 OAuth 토큰은 거부한다(세션 폐기 전 남은 토큰 포함).
  if (!user || user.withdrawalStatus) return null

  const bound = await prisma.spaceAgent.findUnique({
    where: { oauthClientId: clientId },
    select: { id: true, spaceId: true, kind: true, scopes: true, status: true },
  })
  // 바인딩은 그 Space 구성원에게만 적용한다. 구성원이 아니면 바인딩을 무시하고 일반 사용자 경로로 —
  // 남이 client_id 를 먼저 묶어도(client_id 는 비밀이 아니다) 다른 Space 사용자의 접속을 막지 못하게.
  // 바인딩만으로 Space 를 주지 않는다는 원칙은 그대로(구성원 확인 후에만 그 Space).
  const member =
    bound &&
    (await prisma.spaceMember.findUnique({
      where: { spaceId_userId: { spaceId: bound.spaceId, userId } },
      select: { role: true },
    }))
  if (bound && member) {
    if (bound.kind !== 'integration')
      return { ok: false, reason: '연동 계정이 아닌 신원에 묶인 클라이언트입니다' }
    if (bound.status !== 'ACTIVE') return { ok: false, reason: '연동 계정이 비활성화되었습니다' }
    return {
      ok: true,
      principal: {
        spaceId: bound.spaceId,
        actor: { type: 'integration', id: bound.id },
        // 저장 scope 는 현재 Space 역할 상한을 넘지 못한다(요청마다 역할을 다시 읽는다).
        scopes: parseStoredScopes(bound.scopes).filter((sc) =>
          roleCeiling(member.role as Role).includes(sc)
        ),
        requesterUserId: userId,
      },
    }
  }

  const allow = allowedClientIds()
  if (allow.length > 0 && !allow.includes(clientId)) return null

  const memberships = await prisma.spaceMember.findMany({
    where: { userId },
    select: { spaceId: true, role: true },
  })
  // 연결 안 된 OAuth 사용자도 선택된 Space 의 역할 상한을 항상 적용한다(플래그 무관).
  const asUser = (m: { spaceId: string; role: string }): Resolution => ({
    ok: true,
    principal: {
      spaceId: m.spaceId,
      actor: { type: 'user', id: userId },
      scopes: [...roleCeiling(m.role as Role)],
    },
  })

  if (requestedSpaceId) {
    const picked = memberships.find((m) => m.spaceId === requestedSpaceId)
    return picked ? asUser(picked) : { ok: false, reason: '요청한 작업 공간의 구성원이 아닙니다' }
  }
  if (memberships.length === 1) return asUser(memberships[0])
  if (memberships.length === 0) return { ok: false, reason: '소속 작업 공간이 없습니다' }
  return {
    ok: false,
    reason:
      `여러 작업 공간에 속해 있어 작업 공간을 정할 수 없습니다. ${SPACE_HEADER} 헤더를 보내거나, ` +
      `작업 공간 관리자에게 이 클라이언트(client_id=${clientId})를 연동 계정에 연결해 달라고 요청하세요.`,
  }
}

/**
 * OAuth access token 의 세션이 아직 살아 있는지. 사용자가 계정 설정에서 AI 앱 연결을 해제하면(revokeGrant)
 * Supabase 가 그 클라이언트의 세션을 지우므로, 서명이 유효한 토큰도 만료 전에 즉시 막힌다.
 * Supabase `/user` 의 OAuth 토큰 허용은 임시 호환이라 쓰지 않고 auth.sessions 를 직접 본다.
 */
async function oauthSessionAlive(sessionId: unknown, userId: string, clientId: string) {
  if (typeof sessionId !== 'string' || !sessionId) return false
  const rows = await prisma.$queryRaw<{ ok: number }[]>`
    SELECT 1 AS ok FROM auth.sessions
    WHERE id = ${sessionId}::uuid AND user_id = ${userId}::uuid AND oauth_client_id = ${clientId}::uuid
      AND (not_after IS NULL OR not_after > now())
    LIMIT 1`
  return rows.length > 0
}

/**
 * MCP bearer 토큰 검증기(withMcpAuth). 사람(Supabase OAuth JWT)과 에이전트(wdk_agt_) 토큰을 모두 받는다.
 * 결과 extra = { spaceId, actor, scopes } 또는 { authError }.
 *
 * Space 결정 규칙:
 *  1. `wdk_agt_` 토큰: 토큰의 에이전트가 속한 Space로 고정.
 *  2. Supabase JWT: getClaims(JWKS 서명 검증) 뒤 aud === 'authenticated',
 *     iss === `${NEXT_PUBLIC_SUPABASE_URL(끝 슬래시 제거)}/auth/v1`, client_id 필수(브라우저 세션 JWT 거부).
 *  3. client_id가 연동 계정(SpaceAgent.oauthClientId)에 묶여 있으면 actor = 연동 계정, Space = 그 Space.
 *     그 Space 구성원에게만 적용 — 비구성원은 바인딩을 무시하고 4번 경로(선점 DoS 방지).
 *  4. 묶여 있지 않거나 바인딩 Space 비구성원이면 actor = user. `x-workdeck-space-id` 헤더(구성원이어야 함) → 멤버십 1개면 그 Space →
 *     2개 이상이면 client_id를 알려 주는 authError(최고참 멤버십으로 떨어지지 않는다).
 *  5. MCP_ALLOWED_CLIENT_IDS(쉼표 구분, 선택)가 있으면 4번 경로의 client_id는 목록에 있을 때만 허용.
 *
 * 모든 예외(JWKS 실패·malformed 토큰·DB 오류·모르는 저장 scope)는 undefined(401)이다.
 * 로그에는 토큰 원문을 남기지 않는다.
 */
export async function verifyToken(
  req: Request,
  bearerToken?: string
): Promise<AuthInfo | undefined> {
  if (!bearerToken) return undefined
  const isWorker = bearerToken.startsWith(WORKER_TOKEN_PREFIX)
  const isTurn = bearerToken.startsWith(TURN_TOKEN_PREFIX)
  const isAgent = isTurn || bearerToken.startsWith(AGENT_TOKEN_PREFIX)
  try {
    if (isWorker) {
      // Hermes 연결기 중계가 작업이 없을 때 쓰는 "목록 전용" 신원 — 인증은 통과시키되 실행은 거절한다.
      // Hermes MCP 클라이언트가 유휴 때도 initialize·tools/list 에 성공해야 도구가 parked 로 빠지지 않는다.
      const w = await authenticateWorker(new Headers({ 'x-worker-api-key': bearerToken }), {
        allowAgentBound: true,
        touchLastUsed: false, // MCP 핑마다 DB 를 쓰지 않는다
      })
      if ('error' in w || w.scope.kind !== 'space' || !w.scope.agentId) return undefined
      const agent = await prisma.spaceAgent.findFirst({
        where: {
          id: w.scope.agentId,
          spaceId: w.scope.spaceId,
          status: 'ACTIVE',
          kind: 'agent',
          executor: 'hermes',
        },
        select: { id: true },
      })
      if (!agent) return undefined
      return {
        token: bearerToken,
        scopes: [],
        clientId: agent.id,
        extra: { authError: '진행 중인 작업이 없어 도구를 실행할 수 없습니다.' },
      }
    }
    if (isAgent) {
      const principal = isTurn
        ? await verifyTurnCredential(bearerToken)
        : await verifyAgentToken(bearerToken)
      if (!principal) return undefined
      return {
        token: bearerToken,
        scopes: principal.scopes,
        clientId: principal.actor.id,
        extra: { ...principal },
      }
    }

    const { data, error } = await authClient().auth.getClaims(bearerToken)
    if (error || !data?.claims) return undefined
    const claims = data.claims as Record<string, unknown>
    const sub = typeof claims.sub === 'string' ? claims.sub : null
    const clientId =
      typeof claims.client_id === 'string' && claims.client_id ? claims.client_id : null
    const expectedIss = `${(process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').replace(/\/+$/, '')}/auth/v1`
    if (!sub || !clientId) return undefined
    if (!audIncludes(claims.aud, 'authenticated') || claims.iss !== expectedIss) return undefined
    if (!(await oauthSessionAlive(claims.session_id, sub, clientId))) return undefined

    const resolution = await resolveUserPrincipal(sub, clientId, req.headers.get(SPACE_HEADER))
    if (!resolution) return undefined
    if (!resolution.ok)
      return { token: bearerToken, scopes: [], clientId, extra: { authError: resolution.reason } }
    return {
      token: bearerToken,
      scopes: resolution.principal.scopes,
      clientId,
      extra: { ...resolution.principal },
    }
  } catch (err) {
    // 예외 메시지에는 토큰 일부(tokenId 등)가 섞일 수 있어 종류만 남긴다.
    console.error(
      `[mcp-auth] ${isAgent ? '에이전트 토큰' : 'JWT'} 검증 중 예외 → 401`,
      err instanceof Error ? err.name : typeof err
    )
    return undefined
  }
}
