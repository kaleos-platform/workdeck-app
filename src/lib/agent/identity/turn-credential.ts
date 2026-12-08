import crypto from 'node:crypto'
import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { timingSafeEqualString } from '@/lib/crypto/timing-safe'
import { hashWorkerToken } from '@/lib/worker-auth'
import { parseStoredScopes, type McpPrincipal, type Scope } from './principal'

/**
 * 작업(AgentTurn) 실행 자격: `wdk_turn_<credentialId>.<secret>`.
 * 작업 하나에 하나, RUNNING·기한 안에서만 유효하다. wdk_agt_ 토큰과 달리 verifyAgentToken 은 받지 않는다.
 * 평문은 issueTurnCredential 반환값에서 한 번만 나온다.
 */
export const TURN_TOKEN_PREFIX = 'wdk_turn_'
export const TURN_CREDENTIAL_MAX_MS = 30 * 60_000
const TURN_TOKEN_RE = /^wdk_turn_([a-z0-9]{20,40})\.([A-Za-z0-9_-]{43})$/

export async function issueTurnCredential(turn: {
  id: string
  agentId: string
  deadlineAt: Date
}): Promise<{ credentialId: string; token: string; expiresAt: Date }> {
  const expiresAt = new Date(
    Math.min(turn.deadlineAt.getTime(), Date.now() + TURN_CREDENTIAL_MAX_MS)
  )
  const secret = crypto.randomBytes(32).toString('base64url') // 43자
  const row = await prisma.agentTurnCredential.create({
    data: {
      turnId: turn.id,
      agentId: turn.agentId,
      secretHash: hashWorkerToken(secret),
      expiresAt,
    },
    select: { id: true },
  })
  return { credentialId: row.id, token: `${TURN_TOKEN_PREFIX}${row.id}.${secret}`, expiresAt }
}

/** 신뢰할 수 없는 맥락의 작업은 비밀값(secret:*) scope 를 받지 않는다. */
export function turnScopes(scopes: Scope[], untrusted: boolean): Scope[] {
  return untrusted ? scopes.filter((s) => !s.startsWith('secret:')) : scopes
}

/**
 * 작업 principal. untrusted 면 tokenId 를 비워 바로 실행(writeGrants) 경로를 막고 승인 큐만 거치게 한다.
 * 외부 실행기(MCP)와 내장 실행기가 같은 규칙을 쓰도록 한 곳에서 만든다.
 */
export function turnPrincipalOf(
  turn: {
    id: string
    workId: string
    requesterUserId: string
    requesterSlackUserId: string
    untrustedContext: boolean
  },
  agent: { id: string; spaceId: string; scopes: Scope[] },
  credentialId: string
): McpPrincipal {
  return {
    spaceId: agent.spaceId,
    actor: { type: 'agent', id: agent.id },
    scopes: turnScopes(agent.scopes, turn.untrustedContext),
    requesterUserId: turn.requesterUserId,
    ...(turn.untrustedContext ? {} : { tokenId: `turn:${credentialId}` }),
    turn: {
      id: turn.id,
      workId: turn.workId,
      requesterUserId: turn.requesterUserId,
      requesterSlackUserId: turn.requesterSlackUserId,
      untrustedContext: turn.untrustedContext,
    },
  }
}

export async function verifyTurnCredential(
  raw: string,
  now = new Date()
): Promise<McpPrincipal | null> {
  const m = TURN_TOKEN_RE.exec(raw)
  if (!m) return null
  const row = await prisma.agentTurnCredential.findUnique({
    where: { id: m[1] },
    select: {
      id: true,
      agentId: true,
      secretHash: true,
      expiresAt: true,
      revokedAt: true,
      turn: {
        select: {
          id: true,
          agentId: true,
          spaceId: true,
          status: true,
          deadlineAt: true,
          workId: true,
          requesterUserId: true,
          requesterSlackUserId: true,
          untrustedContext: true,
        },
      },
      agent: { select: { id: true, spaceId: true, kind: true, scopes: true, status: true } },
    },
  })
  if (!row) return null
  if (!timingSafeEqualString(hashWorkerToken(m[2]), row.secretHash)) return null
  if (row.revokedAt || row.expiresAt <= now) return null
  if (row.turn.status !== 'RUNNING' || row.turn.deadlineAt <= now) return null
  if (row.agent.status !== 'ACTIVE' || row.agent.kind !== 'agent') return null
  if (row.turn.agentId !== row.agent.id || row.agentId !== row.agent.id) return null
  // 방어 심층: 작업과 에이전트의 Space 가 같아야 한다.
  if (row.turn.spaceId !== row.agent.spaceId) return null
  return turnPrincipalOf(
    row.turn,
    { id: row.agent.id, spaceId: row.agent.spaceId, scopes: parseStoredScopes(row.agent.scopes) },
    row.id
  )
}

/** 작업 종료 때 부른다(finishTurn 이 tx 를 넘겨 같은 트랜잭션에서 폐기). 이미 폐기돼도 안전하다. */
export async function revokeTurnCredential(
  turnId: string,
  tx?: Prisma.TransactionClient
): Promise<void> {
  // PrismaClient 와 TransactionClient 를 섞으면(유니언·대입) TS2321(타입 비교 스택 초과)이 난다 — 분기로 나눈다.
  const args = { where: { turnId, revokedAt: null }, data: { revokedAt: new Date() } }
  if (tx) await tx.agentTurnCredential.updateMany(args)
  else await prisma.agentTurnCredential.updateMany(args)
}
