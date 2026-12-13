import crypto from 'node:crypto'
import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { timingSafeEqualString } from '@/lib/crypto/timing-safe'
import { hashWorkerToken } from '@/lib/worker-auth'
import type { Role } from '@/lib/auth/roles'
import { parseStoredScopes, type McpPrincipal, type Scope } from './principal'
import { turnScopes, turnScopesFor } from './turn-scopes'

export { revalidateTurnScopes, turnScopes, turnScopesFor } from './turn-scopes'

/**
 * 작업(AgentTurn) 실행 자격: `wdk_turn_<credentialId>.<secret>`.
 * 작업 하나에 하나, RUNNING·기한 안에서만 유효하다. wdk_agt_ 토큰과 달리 verifyAgentToken 은 받지 않는다.
 * 평문은 issueTurnCredential 반환값에서 한 번만 나온다.
 */
export const TURN_TOKEN_PREFIX = 'wdk_turn_'
export const TURN_CREDENTIAL_MAX_MS = 30 * 60_000
const TURN_TOKEN_RE = /^wdk_turn_([a-z0-9]{20,40})\.([A-Za-z0-9_-]{43})$/

export async function issueTurnCredential(
  turn: {
    id: string
    agentId: string
    deadlineAt: Date
  },
  tx?: Prisma.TransactionClient
): Promise<{ credentialId: string; token: string; expiresAt: Date }> {
  const expiresAt = new Date(
    Math.min(turn.deadlineAt.getTime(), Date.now() + TURN_CREDENTIAL_MAX_MS)
  )
  const secret = crypto.randomBytes(32).toString('base64url') // 43자
  const args = {
    data: {
      turnId: turn.id,
      agentId: turn.agentId,
      secretHash: hashWorkerToken(secret),
      expiresAt,
    },
    select: { id: true },
  }
  // PrismaClient 와 TransactionClient 를 섞으면 TS2321 이 나므로 분기로 나눈다(revokeTurnCredential 과 같다).
  const row = tx
    ? await tx.agentTurnCredential.create(args)
    : await prisma.agentTurnCredential.create(args)
  return { credentialId: row.id, token: `${TURN_TOKEN_PREFIX}${row.id}.${secret}`, expiresAt }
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
  credentialId: string,
  /** 요청자의 Space 역할 — 역할 상한 플래그가 켜졌을 때만 쓴다(없으면 null = 구성원 아님). */
  requesterRole: Role | null = null
): McpPrincipal {
  return {
    spaceId: agent.spaceId,
    actor: { type: 'agent', id: agent.id },
    scopes: turnScopesFor({
      agentScopes: agent.scopes,
      untrusted: turn.untrustedContext,
      requesterRole,
    }),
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
          job: { select: { status: true } },
        },
      },
      agent: { select: { id: true, spaceId: true, kind: true, scopes: true, status: true } },
    },
  })
  if (!row) return null
  if (!timingSafeEqualString(hashWorkerToken(m[2]), row.secretHash)) return null
  if (row.revokedAt || row.expiresAt <= now) return null
  if (row.turn.status !== 'RUNNING' || row.turn.deadlineAt <= now) return null
  if (row.turn.job?.status === 'CANCELED') return null
  if (row.agent.status !== 'ACTIVE' || row.agent.kind !== 'agent') return null
  if (row.turn.agentId !== row.agent.id || row.agentId !== row.agent.id) return null
  // 방어 심층: 작업과 에이전트의 Space 가 같아야 한다.
  if (row.turn.spaceId !== row.agent.spaceId) return null
  // 요청자가 더는 구성원이 아니면 거부한다(fail closed). 역할은 플래그가 켜졌을 때 scope 상한에 쓴다.
  const member = await prisma.spaceMember.findUnique({
    where: { spaceId_userId: { spaceId: row.turn.spaceId, userId: row.turn.requesterUserId } },
    select: { role: true },
  })
  if (!member) return null
  return turnPrincipalOf(
    row.turn,
    { id: row.agent.id, spaceId: row.agent.spaceId, scopes: parseStoredScopes(row.agent.scopes) },
    row.id,
    member.role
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
