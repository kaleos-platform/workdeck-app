import { prisma } from '@/lib/prisma'
import { deckUnavailableReason } from '@/lib/billing/entitlement'
import { AUDIT_UNAVAILABLE, finishToolAudit, maskSecrets, startToolAudit } from '@/lib/agent/audit'
import { isPrismaError } from '@/lib/agent/tools/run-tool'
import { StaleBaseVersionError } from '@/lib/agent/tools/errors'
import { checkPolicy } from '@/lib/agent/policy/check'
import { roleCeilingEnabled, type ActorType } from '@/lib/agent/identity/principal'
import { withTxRetry } from '@/lib/concurrency'
import type { Prisma } from '@/generated/prisma/client'
import type { ActionExecContext } from './types'
import { lockJob } from '@/lib/agent/jobs/state'
import { getActionDefinition } from './registry'
import { hasRole, type Role } from '@/lib/auth/roles'
import {
  deciderDenial,
  hasAutoExecGrant,
  isExternalAction,
  needsWebReview,
  requiredDecisionRole,
  startOfTodayKst,
  trustedDailyLimit,
  WEB_REVIEW_REQUIRED,
} from './decision-policy'

// 결정 결과 — API·Slack 핸들러가 그대로 응답에 쓴다.
export type DecisionOutcome =
  | { ok: true; status: 'EXECUTED'; result: unknown }
  | { ok: false; status: 'FAILED'; error: string }
  | { ok: false; status: 'REJECTED' }
  // 이미 다른 요청이 처리했거나 대기 상태가 아님 — 경합 패자/무효 요청.
  | { ok: false; status: 'CONFLICT'; message: string }
  // 구독 만료(LOCKED) Space — 결정하지 않고 PENDING 그대로 둔다.
  | { ok: false; status: 'BLOCKED'; message: string }
  // PENDING이지만 expiresAt이 지남 — EXPIRED 전환(lazy expire·cron) 전이라도 승인 차단.
  | { ok: false; status: 'EXPIRED'; message: string }
  // 결정자가 Space 구성원이 아니거나 역할 부족(지출 제안은 OWNER) — 상태를 바꾸지 않는다.
  | { ok: false; status: 'FORBIDDEN'; message: string }

/**
 * 액션 승인 + 즉시 실행. 동시 승인 경합을 조건부 update로 차단한다.
 *
 * 핵심 불변식: 실행 게이트는 `updateMany({ where:{ id, status:PENDING } })`가
 * **count===1**을 반환하는 것. execute는 반드시 그 성공 이후에만 호출된다
 * (findUnique로 상태를 읽고 판단하는 TOCTOU 금지). 두 요청이 동시에 승인하면
 * DB의 WHERE status='PENDING'이 하나만 통과시키므로 execute는 정확히 1회 실행된다.
 *
 * 상태 전이: PENDING --(승인 게이트 count=1)--> APPROVED
 *   --(실행 감사 행 생성 실패)--> FAILED(실행하지 않음)
 *   --(execute 성공)--> EXECUTED(+result) / --(execute throw)--> FAILED(+error).
 * execute가 throw해도 APPROVED에 머물지 않는다. 실행 감사(tool: 'action:<actionType>')는 여기서만 쓴다.
 */
export const ACTION_INTERNAL_ERROR = '액션 실행 중 내부 오류가 발생했습니다'

/**
 * 실행 오류 문구 — AgentPendingAction.error(승인 UI·Slack 승인 채널에 게시)와 감사 행에 같이 쓴다.
 * Prisma 오류는 메시지에 쿼리·인자가 섞이므로 일반 문구(로그·감사에는 종류·코드만).
 * 그 밖(도메인·외부 API 오류)은 승인자가 맥락을 보도록 비밀 마스킹 후 1000자로 남긴다.
 */
function executionError(err: unknown): string {
  if (isPrismaError(err)) {
    const code = (err as { code?: unknown }).code
    console.error(
      '[agent] 액션 실행 중 DB 오류',
      `${(err as Error).name}${typeof code === 'string' ? ` ${code}` : ''}`
    )
    return ACTION_INTERNAL_ERROR
  }
  const raw = err instanceof Error ? err.message : '실행 중 알 수 없는 오류'
  return maskSecrets(raw).slice(0, 1000)
}

export async function approveAndExecute(
  actionId: string,
  deciderId: string,
  /** 호출자가 전문을 보여주는 웹 단건 승인일 때만 true. 기본값은 Slack·일괄처럼 미확인으로 본다. */
  opts: {
    webReviewed?: boolean
    /**
     * 「쓰기 권한 바로 실행」 경로 — 게이트 트랜잭션 안에서 에이전트(·토큰) 행과 결정자 SpaceMember 행을 잠그고
     * ACTIVE·scope·부여자(agent)·토큰 상태·결정자 소속과 역할을 다시 확인한다. 하나라도 맞지 않으면 전이하지 않는다(액션은 PENDING 유지).
     * scope 회수·토큰 폐기·결정자 강등/제거와 행 잠금으로 직렬화된다.
     *  - agent: 토큰 필수, writeGrants[requiredScope].userId === deciderId
     *  - integration: deciderId 는 MCP principal 이 인증한 구성원(호출자가 보장), 부여자 대조는 하지 않는다
     *  - user·integration 공통(신뢰 계정): 잠근 결정자 행의 autoExecGrants[requiredScope] 가 있어야 하고 하루 한도 안이어야 한다.
     *    grant 가 있으면 ADMIN 요구를 대신한다(OWNER 요구는 대신하지 않는다).
     */
    autoGate?: {
      kind: 'agent' | 'integration' | 'user'
      agentId?: string // user(구성원 본인 세션)는 에이전트 행이 없다
      tokenId?: string
      requiredScope: string
    }
  } = {}
): Promise<DecisionOutcome> {
  const now = new Date()

  // 승인 게이트 **이전**의 entitlement 검사 — MCP·Slack·웹 승인이 모두 이 함수를 지난다.
  // 여기서만 막으면 UI 가드가 없는 외부 토큰 경로까지 한 번에 닫힌다.
  // 상태를 바꾸지 않고 PENDING으로 남기므로 재구독 후 그대로 승인할 수 있고,
  // 승인 게이트의 "updateMany count===1" 불변식도 건드리지 않는다.
  const pre = await prisma.agentPendingAction.findUnique({
    where: { id: actionId },
    select: {
      status: true,
      spaceId: true,
      deckKey: true,
      actionType: true,
      payload: true,
      requesterUserId: true,
      actorType: true,
      actorId: true,
      workId: true,
    },
  })
  if (pre?.status === 'PENDING') {
    // 결정자 역할 검사 — Slack·웹·MCP 승인 경로가 모두 이 함수를 지나므로 여기서 한 번에 닫는다.
    // 검사와 아래 updateMany 게이트 사이에 짧은 창이 있다: 그 사이 결정자 역할 강등이나
    // approvalLimitKrw·payload 변경은 반영되지 않는다(payload 는 생성 후 불변, 역할 변경은 드묾).
    // 바로 실행(신뢰 계정)은 grant 가 ADMIN 요구를 대신한다 — 사람 승인 경로(autoGate 없음)는 그대로.
    const trustedScope =
      opts.autoGate && opts.autoGate.kind !== 'agent' ? opts.autoGate.requiredScope : undefined
    const denial = await deciderDenial(pre, deciderId, 'approve', trustedScope)
    if (denial) return { ok: false, status: 'FORBIDDEN', message: denial }
    if (!opts.webReviewed && needsWebReview(pre)) {
      return { ok: false, status: 'BLOCKED', message: WEB_REVIEW_REQUIRED }
    }
    const blocked = await deckUnavailableReason(pre.spaceId, pre.deckKey)
    if (blocked) return { ok: false, status: 'BLOCKED', message: blocked }
    // 정책 재검사 — 승인이 최대 72시간 뒤에 올 수 있어 제안 뒤 추가된 규칙·시간대도 여기서 걸린다.
    // 거부면 PENDING 으로 두고(낮 재승인 가능), 바로 실행은 승인 필요 규칙에도 열지 않는다.
    const pdef = getActionDefinition(pre.actionType)
    if (pdef) {
      const policy = await checkPolicy(pre.spaceId, pdef, pre.payload)
      if (policy.verdict === 'reject' || (policy.verdict === 'require_approval' && opts.autoGate)) {
        return {
          ok: false,
          status: 'BLOCKED',
          message:
            policy.verdict === 'reject'
              ? `정책 위반: ${policy.reason}`
              : `정책에 따라 승인이 필요합니다: ${policy.reason}`,
        }
      }
    }
    // 바로 실행은 외부 반영 액션에 쓰지 않는다 — 호출자가 잘못 요청해도 여기서 막는다.
    if (opts.autoGate && isExternalAction(pre)) {
      return { ok: false, status: 'BLOCKED', message: '외부 반영 액션은 승인이 필요합니다' }
    }
  }

  // 게이트: PENDING 이고 아직 만료되지 않은 경우에만 APPROVED 로 전이.
  // expiresAt 을 보지 않으면 EXPIRED 전환(목록 lazy expire·하루 1회 cron) 전의
  // 만료 액션이 그대로 승인·실행된다 — 가격 쓰기의 6시간 만료가 무효가 된다.
  const transition = (db: Pick<typeof prisma, 'agentPendingAction'>) =>
    db.agentPendingAction.updateMany({
      where: { id: actionId, status: 'PENDING', expiresAt: { gt: now } },
      data: {
        status: 'APPROVED',
        decidedBy: deciderId,
        decidedAt: now,
        ...(opts.autoGate ? { autoExecuted: true } : {}),
      },
    })
  const autoGate = opts.autoGate
  const requiredRole: Role | null =
    autoGate && pre ? await requiredDecisionRole(pre, 'approve') : null
  const turnCredId =
    autoGate?.kind === 'agent' && autoGate.tokenId?.startsWith('turn:')
      ? autoGate.tokenId.slice('turn:'.length)
      : null
  // 작업 자격 — 잠글 턴 id·Job id 를 잠금 없이 먼저 읽는다(자격의 turnId·턴의 jobId 는 생성 뒤 바뀌지 않는다).
  const turnRef = turnCredId
    ? await prisma.agentTurnCredential.findUnique({
        where: { id: turnCredId },
        select: { turnId: true, turn: { select: { jobId: true } } },
      })
    : null
  const turnId = turnRef?.turnId ?? null
  const turnJobId = turnRef?.turn?.jobId ?? null
  // 작업 자격 바로 실행은 executeInTx 를 선언한 액션을 항상(플래그와 무관) 게이트 트랜잭션 안에서 쓰기까지 끝낸다
  // (게이트 뒤 취소·강등이 쓰기 사이에 끼어들지 못하게). 역할 상한 플래그가 켜졌을 때는 추가로 ① 요청자 역할(≥ 승인 필요 역할)을
  // 확인하고 ② 선언이 없는 액션은 승인 대기로 둔다. 플래그가 꺼져 있으면 선언 없는 액션은 게이트 뒤 execute 하되 직전에 턴·자격을 다시 확인한다.
  const ceiling = turnCredId !== null && roleCeilingEnabled()
  const inTxExec =
    turnCredId !== null &&
    pre !== null &&
    getActionDefinition(pre.actionType)?.executeInTx !== undefined

  // 게이트 트랜잭션 안에서 바로 실행을 끝낸 결과(inTxExec 일 때만). 재시도 때마다 비운다.
  let inTxResult = null as { result: unknown } | null
  // 쓰기 시도가 시작됐는가(전이 성공 뒤) — 이 뒤의 오류는 실행 실패로 다룬다. 감사 행은 재시도해도 하나만 만든다.
  let attempted = false as boolean
  let inTxStarted = 0

  // 게이트 트랜잭션 안에서는 전역 prisma 를 쓰지 않는다(운영 풀 max=1 — 트랜잭션이 커넥션을 쥔 채 다른 쿼리를 기다리면 교착).
  // 그래서 실행 의도 감사 행은 트랜잭션을 열기 **전에** 남긴다. 못 남기면 실행하지 않는다.
  let inTxAuditId = null as string | null
  if (inTxExec && pre?.status === 'PENDING') {
    try {
      inTxAuditId = await startToolAudit({
        spaceId: pre.spaceId,
        workId: pre.workId ?? `act_${actionId}`,
        actor: { type: pre.actorType as ActorType, id: pre.actorId },
        requesterUserId: pre.requesterUserId,
        tool: `action:${pre.actionType}`,
        args: (pre.payload ?? {}) as Record<string, unknown>,
        actionId,
        deciderUserId: deciderId,
      })
    } catch {
      return { ok: false, status: 'BLOCKED', message: AUDIT_UNAVAILABLE }
    }
  }
  const auditStarted = Date.now()
  // 게이트가 닫혔거나 실행하지 못한 경우에도 만든 감사 행은 반드시 마무리한다.
  const closeInTxAudit = async (outcome: 'ok' | 'error' | 'denied', error?: string) => {
    if (!inTxAuditId) return
    await finishToolAudit(inTxAuditId, {
      outcome,
      ...(error ? { error } : {}),
      durationMs: Date.now() - (inTxStarted || auditStarted),
      decryptedCredentialIds: [],
    })
  }

  // 게이트 트랜잭션 안 재검사에서 Deck 이 막힌 사유 — 있으면 전이하지 않고 BLOCKED 로 돌려보낸다.
  let deckBlocked = null as string | null

  const runGate = async (tx: Prisma.TransactionClient) => {
    attempted = false
    inTxResult = null
    deckBlocked = null
    if (!autoGate) return null
    // 잠금 순서(작업 자격): Job → 턴 → 자격 → 에이전트 → 구성원. 그 밖의 경로는 에이전트 → 토큰 → 구성원 그대로다.
    const job = turnJobId !== null ? await lockJob(tx, turnJobId) : null
    const turns =
      turnCredId !== null
        ? await tx.$queryRaw<Array<{ status: string; agentId: string; spaceId: string }>>`
          SELECT "status", "agentId", "spaceId" FROM "AgentTurn" WHERE "id" = ${turnId ?? ''} FOR UPDATE`
        : []
    const turnCreds =
      turnCredId !== null
        ? // 작업 자격 — 바로 실행은 작업 실행 중 동기로 일어나므로 자격이 살아 있어야 한다.
          await tx.$queryRaw<Array<{ revokedAt: Date | null; expiresAt: Date | null }>>`
          SELECT "revokedAt", "expiresAt" FROM "AgentTurnCredential"
          WHERE "id" = ${turnCredId} AND "agentId" = ${autoGate.agentId} AND "turnId" = ${turnId ?? ''} FOR UPDATE`
        : []
    // user(구성원 본인 세션)는 에이전트 행이 없어 결정자 SpaceMember 행만 잠근다(scope 는 runTool 이 검사).
    const agents =
      autoGate.kind === 'user'
        ? []
        : await tx.$queryRaw<
            Array<{ status: string; scopes: string[]; writeGrants: unknown }>
          >`SELECT "status", "scopes", "writeGrants" FROM "SpaceAgentIdentity" WHERE "id" = ${autoGate.agentId} AND "spaceId" = ${pre?.spaceId} FOR UPDATE`
    const tokens =
      autoGate.kind !== 'agent'
        ? []
        : turnCredId !== null
          ? turnCreds
          : await tx.$queryRaw<Array<{ revokedAt: Date | null; expiresAt: Date | null }>>`
          SELECT "revokedAt", "expiresAt" FROM "AgentToken"
          WHERE "id" = ${autoGate.tokenId ?? ''} AND "agentId" = ${autoGate.agentId} FOR UPDATE`
    // 결정자 강등·제거 경합 — 소속·역할을 이 트랜잭션 안에서 잠그고 다시 확인한다.
    // 요청자 역할도 볼 때는 두 행을 userId 순으로 한 번에 잠근다(순서 고정).
    const requesterId = ceiling ? (pre?.requesterUserId ?? null) : null
    const members =
      requesterId !== null
        ? await tx.$queryRaw<Array<{ userId: string; role: string; autoExecGrants: unknown }>>`
          SELECT "userId", "role"::text AS "role", "autoExecGrants" FROM "SpaceMember"
          WHERE "spaceId" = ${pre?.spaceId} AND "userId" IN (${deciderId}, ${requesterId})
          ORDER BY "userId" FOR UPDATE`
        : await tx.$queryRaw<Array<{ userId?: string; role: string; autoExecGrants: unknown }>>`
          SELECT "role"::text AS "role", "autoExecGrants" FROM "SpaceMember"
          WHERE "spaceId" = ${pre?.spaceId} AND "userId" = ${deciderId} FOR UPDATE`
    const agent = agents[0]
    const token = tokens[0]
    const member = requesterId !== null ? members.find((m) => m.userId === deciderId) : members[0]
    const requester =
      requesterId !== null ? members.find((m) => m.userId === requesterId) : undefined
    const grants = (agent?.writeGrants ?? {}) as Record<string, { userId?: string } | undefined>
    const tokenOk =
      autoGate.kind !== 'agent' ||
      (token !== undefined &&
        token.revokedAt === null &&
        (token.expiresAt === null || token.expiresAt > now))
    const grantOk =
      autoGate.kind !== 'agent' || grants[autoGate.requiredScope]?.userId === deciderId
    const agentOk =
      autoGate.kind === 'user' ||
      (agent?.status === 'ACTIVE' && agent.scopes.includes(autoGate.requiredScope))
    // 작업 자격이면 턴이 RUNNING 이고 이 에이전트·Space 의 턴이어야 한다.
    // Job 이 있으면 취소되지 않았어야 한다(I1).
    const turnOk =
      turnCredId === null ||
      (job?.status !== 'CANCELED' &&
        turns[0]?.status === 'RUNNING' &&
        turns[0].agentId === autoGate.agentId &&
        turns[0].spaceId === pre?.spaceId)
    const requesterOk =
      !ceiling ||
      (requester !== undefined &&
        requiredRole !== null &&
        hasRole(requester.role as Role, requiredRole))
    // 신뢰 계정(user·integration) — 잠근 행의 grant 와 하루 한도를 같은 트랜잭션에서 확인한다.
    // 같은 구성원의 게이트는 위 행 잠금으로 줄 서므로 동시 요청도 한 건씩 센다.
    let trustedOk = true
    let trusted = false
    if (autoGate.kind !== 'agent') {
      trusted =
        member !== undefined && hasAutoExecGrant(member.autoExecGrants, autoGate.requiredScope)
      trustedOk =
        trusted &&
        (await tx.agentPendingAction.count({
          where: {
            // Space 단위 — 직렬화 잠금(구성원 행)이 (spaceId, userId) 라 집계도 같은 단위로 센다.
            spaceId: pre?.spaceId,
            decidedBy: deciderId,
            autoExecuted: true,
            actorType: { in: ['user', 'integration'] },
            decidedAt: { gte: startOfTodayKst(now) },
            status: { in: ['APPROVED', 'EXECUTED', 'FAILED'] },
          },
        })) < trustedDailyLimit()
    }
    const open =
      trustedOk &&
      turnOk &&
      agentOk &&
      grantOk &&
      tokenOk &&
      requesterOk &&
      (!ceiling || inTxExec) &&
      // Job 이 있는 턴은 executeInTx 없는 액션을 바로 실행하지 않는다 — 게이트 커밋 뒤 쓰기 사이에 cancelJob 이 끼어들 수 있다.
      (turnJobId === null || inTxExec) &&
      member !== undefined &&
      requiredRole !== null &&
      (hasRole(member.role as Role, requiredRole) || (trusted && requiredRole === 'ADMIN'))
    if (!open) return null
    // 사전 검사 뒤 구독·Deck 상태가 바뀐 경우 — 전이 직전에 tx 클라이언트로 다시 본다(전역 prisma 금지: 풀 max=1).
    if (pre) {
      deckBlocked = await deckUnavailableReason(pre.spaceId, pre.deckKey, tx)
      if (deckBlocked) return null
    }
    const transitioned = await transition(tx)
    if (!inTxExec || transitioned.count !== 1) return transitioned

    // 같은 트랜잭션에서 쓰기·EXECUTED 기록까지 끝낸다 — 아래에서 던지면 전이도 함께 롤백된다.
    attempted = true
    const row = await tx.agentPendingAction.findUniqueOrThrow({
      where: { id: actionId },
      select: {
        actionType: true,
        spaceId: true,
        actorType: true,
        actorId: true,
        actorTokenId: true,
        requesterUserId: true,
        workId: true,
        payload: true,
        baseVersion: true,
      },
    })
    const def = getActionDefinition(row.actionType)
    if (!def?.executeInTx) throw new Error(`알 수 없는 액션 유형: ${row.actionType}`)
    const agentRow = await tx.spaceAgent.findFirst({
      where: { id: row.actorId, spaceId: row.spaceId },
      select: { name: true },
    })
    const ctx: ActionExecContext = {
      spaceId: row.spaceId,
      actor: { type: row.actorType as ActorType, id: row.actorId },
      requesterUserId: row.requesterUserId,
      actorTokenId: row.actorTokenId,
      workId: row.workId ?? `act_${actionId}`,
      deciderId,
      actionId,
      baseVersion: row.baseVersion,
      decryptedCredentialIds: [],
      autoExecuted: true,
      actorName: agentRow?.name,
    }
    inTxStarted = Date.now()
    const result = await def.executeInTx(tx, ctx, def.paramsSchema.parse(row.payload))
    await tx.agentPendingAction.update({
      where: { id: actionId },
      data: { status: 'EXECUTED', executedAt: new Date(), result: (result ?? null) as object },
    })
    inTxResult = { result }
    return transitioned
  }

  let gate
  if (!autoGate) {
    // 수동 승인은 트랜잭션이 없다 — 전이 직전 다시 본다(사전 검사 이후 변경 대비).
    if (pre) {
      deckBlocked = await deckUnavailableReason(pre.spaceId, pre.deckKey)
      if (deckBlocked) return { ok: false, status: 'BLOCKED', message: deckBlocked }
    }
    gate = await transition(prisma)
  } else if (turnCredId === null) {
    gate = await prisma.$transaction(runGate)
  } else {
    try {
      gate = await withTxRetry(() => prisma.$transaction(runGate, { timeout: 20_000 }))
    } catch (err) {
      if (!attempted) {
        await closeInTxAudit('error', executionError(err))
        throw err
      }
      // 쓰기 시도 중 오류 — 트랜잭션이 롤백돼 전이도 사라졌다. 제안을 FAILED 로 닫는다(StaleBaseVersion 이면 재제안 허용).
      const error = executionError(err)
      await closeInTxAudit('error', error)
      // 이 정리가 실패하면 로그만 남긴다 — 만료 크론이 PENDING 을 닫는다(최대 72시간 재제안이 막힐 수 있다).
      await prisma.agentPendingAction
        .updateMany({
          where: { id: actionId, status: 'PENDING' },
          data: {
            status: 'FAILED',
            error,
            executedAt: new Date(),
            ...(err instanceof StaleBaseVersionError ? { idempotencyKey: null } : {}),
          },
        })
        .catch((e) => console.error('[agent] 바로 실행 실패 제안 정리 실패', actionId, e))
      return { ok: false, status: 'FAILED', error }
    }
  }
  if (gate === null) {
    await closeInTxAudit('denied')
    return {
      ok: false,
      status: 'BLOCKED',
      message: deckBlocked ?? '바로 실행 조건이 맞지 않습니다',
    }
  }
  if (gate.count !== 1) {
    await closeInTxAudit('denied')
    // count=0 의 사유를 나눠야 사용자가 영문을 안다.
    const current = await prisma.agentPendingAction.findUnique({
      where: { id: actionId },
      select: { status: true, expiresAt: true },
    })
    if (current?.status === 'PENDING' && current.expiresAt <= now) {
      return {
        ok: false,
        status: 'EXPIRED',
        message: '승인 유효기간이 지난 액션입니다. 다시 요청해 주세요',
      }
    }
    return {
      ok: false,
      status: 'CONFLICT',
      message: '이미 처리되었거나 대기 상태가 아닌 액션입니다',
    }
  }

  if (inTxResult !== null) {
    // 게이트 트랜잭션 안에서 쓰기·EXECUTED 기록이 끝났다 — 감사 행만 마무리한다.
    await closeInTxAudit('ok')
    return { ok: true, status: 'EXECUTED', result: inTxResult.result }
  }

  // 게이트 통과 후 payload/actionType 로드 (승자만 도달).
  const action = await prisma.agentPendingAction.findUnique({
    where: { id: actionId },
    select: {
      actionType: true,
      spaceId: true,
      actorType: true,
      actorId: true,
      actorTokenId: true,
      requesterUserId: true,
      workId: true,
      payload: true,
      baseVersion: true,
    },
  })
  if (!action) {
    return { ok: false, status: 'CONFLICT', message: '액션을 찾을 수 없습니다' }
  }

  const fail = async (error: string, releaseKey = false): Promise<DecisionOutcome> => {
    await prisma.agentPendingAction.update({
      where: { id: actionId },
      // 기준 버전 불일치는 반영된 것이 없으므로 멱등 키를 풀어 다시 제안할 수 있게 한다.
      data: {
        status: 'FAILED',
        error,
        executedAt: new Date(),
        ...(releaseKey ? { idempotencyKey: null } : {}),
      },
    })
    return { ok: false, status: 'FAILED', error }
  }

  const def = getActionDefinition(action.actionType)
  if (!def) return fail(`알 수 없는 액션 유형: ${action.actionType}`)

  // 바로 실행이면 결과물 표시용으로 에이전트 이름을 싣는다.
  const autoAgent = opts.autoGate
    ? await prisma.spaceAgent.findFirst({
        where: { id: action.actorId, spaceId: action.spaceId },
        select: { name: true },
      })
    : null

  // 실행 컨텍스트: 제안한 원래 행위자·요청자·workId와 승인자를 따로 싣는다.
  // workId가 없는 레거시 액션은 act_<id>로 묶는다(같은 액션의 감사 행끼리는 이어진다).
  const ctx: ActionExecContext = {
    spaceId: action.spaceId,
    actor: { type: action.actorType as ActorType, id: action.actorId },
    requesterUserId: action.requesterUserId,
    actorTokenId: action.actorTokenId,
    workId: action.workId ?? `act_${actionId}`,
    deciderId,
    actionId,
    baseVersion: action.baseVersion,
    decryptedCredentialIds: [],
    ...(opts.autoGate ? { autoExecuted: true, actorName: autoAgent?.name } : {}),
  }

  // 실행 의도를 먼저 남긴다. 못 남기면 실행하지 않는다(외부 쓰기가 감사 없이 일어나지 않게).
  let auditId: string
  try {
    auditId = await startToolAudit({
      spaceId: ctx.spaceId,
      workId: ctx.workId,
      actor: ctx.actor,
      requesterUserId: ctx.requesterUserId,
      tool: `action:${action.actionType}`,
      args: (action.payload ?? {}) as Record<string, unknown>,
      actionId,
      deciderUserId: deciderId,
    })
  } catch (err) {
    return fail(executionError(err))
  }

  // 실행 — 성공 EXECUTED, 실패 FAILED. try는 execute만 감싼다:
  // 결과 기록(감사 갱신·상태 갱신)이 실패해도 FAILED로 바꾸거나 다시 실행하지 않는다.
  // (EXECUTED 갱신이 실패하면 예외가 호출자에게 올라가고 상태는 APPROVED로 남는다 — 게이트가 PENDING만
  // 통과시키므로 재실행되지 않는다. 감사 행에는 ok가 남는다.)
  const started = Date.now()
  // 작업 자격 바로 실행(executeInTx 없음, 역할 상한 플래그 꺼짐)은 게이트 커밋과 쓰기 사이에 턴 종료·자격 폐기가 끼어들 수 있다 —
  // 쓰기 직전에 턴이 RUNNING 이고 자격이 살아 있는지 다시 확인한다.
  if (turnCredId !== null) {
    const cred = await prisma.agentTurnCredential.findUnique({
      where: { id: turnCredId },
      select: {
        revokedAt: true,
        expiresAt: true,
        turn: { select: { status: true, job: { select: { status: true } } } },
      },
    })
    if (
      !cred ||
      cred.revokedAt !== null ||
      cred.expiresAt <= new Date() ||
      cred.turn.status !== 'RUNNING' ||
      cred.turn.job?.status === 'CANCELED'
    ) {
      await finishToolAudit(auditId, {
        outcome: 'denied',
        durationMs: Date.now() - started,
        decryptedCredentialIds: [],
      })
      return fail('작업이 끝났거나 자격이 폐기되어 실행하지 않았습니다', true)
    }
  }
  let result: unknown
  try {
    const parsed = def.paramsSchema.parse(action.payload)
    result = await def.execute(ctx, parsed)
  } catch (err) {
    const error = executionError(err)
    await finishToolAudit(auditId, {
      outcome: 'error',
      error,
      durationMs: Date.now() - started,
      decryptedCredentialIds: ctx.decryptedCredentialIds,
    })
    return fail(error, err instanceof StaleBaseVersionError)
  }
  await finishToolAudit(auditId, {
    outcome: 'ok',
    durationMs: Date.now() - started,
    decryptedCredentialIds: ctx.decryptedCredentialIds,
  })
  try {
    await prisma.agentPendingAction.update({
      where: { id: actionId },
      data: { status: 'EXECUTED', executedAt: new Date(), result: (result ?? null) as object },
    })
  } catch (err) {
    console.error('[agent] EXECUTED 기록 실패 — APPROVED로 남음', actionId)
    throw err
  }
  return { ok: true, status: 'EXECUTED', result }
}

/**
 * 액션 거부. 승인과 동일한 조건부 전이로 경합을 차단한다.
 */
export async function rejectAction(actionId: string, deciderId: string): Promise<DecisionOutcome> {
  const pre = await prisma.agentPendingAction.findUnique({
    where: { id: actionId },
    select: { status: true, spaceId: true, actionType: true, payload: true },
  })
  if (pre?.status === 'PENDING') {
    const denial = await deciderDenial(pre, deciderId, 'reject')
    if (denial) return { ok: false, status: 'FORBIDDEN', message: denial }
  }
  const gate = await prisma.agentPendingAction.updateMany({
    where: { id: actionId, status: 'PENDING' },
    data: { status: 'REJECTED', decidedBy: deciderId, decidedAt: new Date() },
  })
  if (gate.count !== 1) {
    return {
      ok: false,
      status: 'CONFLICT',
      message: '이미 처리되었거나 대기 상태가 아닌 액션입니다',
    }
  }
  return { ok: false, status: 'REJECTED' }
}

/**
 * 만료된 PENDING 액션을 EXPIRED로 전환한다(lazy expire·cron 공용).
 * 조건부 updateMany라 승인/거부 경합과 안전하게 공존한다.
 * @returns 만료 처리된 건수
 */
export async function expirePendingActions(): Promise<number> {
  const res = await prisma.agentPendingAction.updateMany({
    where: { status: 'PENDING', expiresAt: { lt: new Date() } },
    data: { status: 'EXPIRED' },
  })
  return res.count
}
