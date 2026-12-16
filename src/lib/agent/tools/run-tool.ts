import {
  ALL_SCOPES,
  parseStoredScopes,
  type Actor,
  type McpPrincipal,
} from '@/lib/agent/identity/principal'
import { z } from 'zod'
import { Prisma } from '@/generated/prisma/client'
import { finishToolAudit, maskSecrets, startToolAudit } from '@/lib/agent/audit'
import { ToolUserError } from './errors'
import { newWorkId, normalizeWorkId } from '@/lib/agent/work-id'
import { resolveRequester, SLACK_USER_RE } from '@/lib/agent/requester'
import { deckForScope, deckUnavailableReason } from '@/lib/billing/entitlement'
import { revalidateTurnScopes } from '@/lib/agent/identity/turn-scopes'
import type { McpToolContext, ToolDefinition } from './types'

export class ToolScopeError extends ToolUserError {
  constructor(scope: string) {
    super(`권한(scope)이 없습니다: ${scope}`)
    this.name = 'ToolScopeError'
  }
}

/** withMcpAuth가 넣은 AuthInfo.extra를 검증해 principal로 바꾼다(verifyToken 결과와 짝). */
export function readAuthExtra(
  extra: unknown
): { ok: true; principal: McpPrincipal } | { ok: false; reason: string } {
  const e = (extra ?? {}) as Record<string, unknown>
  if (typeof e.authError === 'string') return { ok: false, reason: e.authError }
  const actor = e.actor as Actor | undefined
  if (
    typeof e.spaceId !== 'string' ||
    !actor ||
    typeof actor.id !== 'string' ||
    typeof actor.type !== 'string'
  ) {
    return { ok: false, reason: '인증 정보가 없습니다' }
  }
  try {
    const principal: McpPrincipal = {
      spaceId: e.spaceId,
      actor,
      scopes: parseStoredScopes(e.scopes),
    }
    if (typeof e.requesterUserId === 'string') principal.requesterUserId = e.requesterUserId
    if (typeof e.tokenId === 'string') principal.tokenId = e.tokenId
    if (e.turn !== undefined) {
      const t = e.turn as Record<string, unknown> | null
      if (
        !t ||
        typeof t.id !== 'string' ||
        typeof t.workId !== 'string' ||
        typeof t.requesterUserId !== 'string' ||
        typeof t.requesterSlackUserId !== 'string' ||
        typeof t.untrustedContext !== 'boolean'
      ) {
        return { ok: false, reason: '인증 정보가 없습니다' }
      }
      principal.turn = {
        id: t.id,
        workId: t.workId,
        requesterUserId: t.requesterUserId,
        requesterSlackUserId: t.requesterSlackUserId,
        untrustedContext: t.untrustedContext,
      }
    }
    return { ok: true, principal }
  } catch {
    return { ok: false, reason: '인증 정보가 없습니다' }
  }
}

export function buildToolContext(
  principal: McpPrincipal,
  meta: { workId?: string }
): McpToolContext {
  // 작업 자격: 작업 정보는 서버가 정한 값만 쓴다(meta.workId 무시). authenticatedUserId 는 넣지 않아
  // 연동 계정 결정자 경로를 피하고, 바로 실행은 tokenId(turn:<id>) + writeGrants 로만 열린다.
  if (principal.turn) {
    return {
      spaceId: principal.spaceId,
      actor: principal.actor,
      scopes: principal.scopes,
      workId: principal.turn.workId,
      requesterUserId: principal.turn.requesterUserId,
      requesterSlackUserId: principal.turn.requesterSlackUserId,
      untrustedContext: principal.turn.untrustedContext,
      turnId: principal.turn.id,
      ...(principal.tokenId ? { actorTokenId: principal.tokenId } : {}),
      decryptedCredentialIds: [],
    }
  }
  return {
    spaceId: principal.spaceId,
    actor: principal.actor,
    scopes: principal.scopes,
    workId: meta.workId ?? newWorkId(),
    requesterUserId: principal.requesterUserId ?? null,
    requesterSlackUserId: null,
    // principal 에서 온 인증된 구성원만 — withRequester(Slack 해석값)가 덮어쓰지 않는 별도 필드.
    // 구성원 본인 OAuth 세션(actor=user)은 actor.id 가 인증된 구성원이다.
    ...(principal.actor.type === 'user'
      ? { authenticatedUserId: principal.actor.id }
      : principal.requesterUserId
        ? { authenticatedUserId: principal.requesterUserId }
        : {}),
    ...(principal.tokenId ? { actorTokenId: principal.tokenId } : {}),
    decryptedCredentialIds: [],
  }
}

/**
 * Slack 멘션으로 동작하는 workdeck 내장 에이전트의 컨텍스트. 쓰기는 여전히 승인 큐만 거친다
 * (actor=system 은 바로 실행 대상이 아니다).
 * slack_post 는 막는다 — 승인 큐를 거치지 않는 예외라, 멘션한 누구나(미확인·외부 발신자 포함)
 * 내장 LLM을 시켜 봇 이름으로 게시하게 할 수 있기 때문이다. slack-tools.ts 가 actor=system 을 서버에서 거부한다.
 */
export function systemToolContext(spaceId: string): McpToolContext {
  return {
    spaceId,
    actor: { type: 'system', id: 'workdeck-agent' },
    scopes: ALL_SCOPES,
    workId: newWorkId(),
    requesterUserId: null,
    requesterSlackUserId: null,
    decryptedCredentialIds: [],
  }
}

/**
 * 컨텍스트에 요청자를 채운다(MCP 라우트·내장 에이전트 공용).
 * Slack 요청자 ID가 오면 그것이 이긴다 — 같은 Space 구성원이면 User.id, 아니면 null(원문 ID는 남긴다).
 * 요청자는 기록용이라 권한을 주지 않는다: 미확인·외부(Slack Connect) 발신자도 쓰기는 승인 큐만 거친다.
 * ID가 없으면 기존 requesterUserId(연동 계정 세션의 구성원)를 그대로 둔다.
 * 구성원 본인 세션(actor=user)은 행위자가 곧 사람이라 요청자를 채우지 않는다.
 */
export async function withRequester(
  ctx: McpToolContext,
  slackUserId: string | null | undefined
): Promise<McpToolContext> {
  // 형식이 틀린 값은 "제공되지 않음" — 쓰레기 값이 확인된 요청자(연동 계정 세션)를 지우지 않게 한다.
  if (!slackUserId || !SLACK_USER_RE.test(slackUserId) || ctx.actor.type === 'user') return ctx
  return { ...ctx, ...(await resolveRequester(ctx.spaceId, slackUserId)) }
}

/** 모든 도구에 공통으로 붙는 메타 인자. 도구 execute에는 전달하지 않는다. */
export const META_ARG_SHAPE = {
  workId: z
    .string()
    .optional()
    .describe(
      '작업 상관 ID. Slack 요청·이전 호출에서 받은 값을 그대로 넘기면 같은 작업으로 묶인다. 없으면 서버가 발급한다.'
    ),
  requesterSlackUserId: z
    .string()
    .optional()
    .describe(
      'Slack에서 요청받은 작업이면 요청한 사람의 Slack 사용자 ID(U로 시작). 서버가 구성원으로 변환해 기록한다.'
    ),
}

export function splitMetaArgs(args: Record<string, unknown>): {
  meta: { workId?: string; requesterSlackUserId?: string }
  toolArgs: Record<string, unknown>
} {
  const { workId, requesterSlackUserId, ...toolArgs } = args
  const normalized = normalizeWorkId(workId)
  return {
    meta: {
      ...(normalized ? { workId: normalized } : {}),
      ...(typeof requesterSlackUserId === 'string' ? { requesterSlackUserId } : {}),
    },
    toolArgs,
  }
}

export const TOOL_INTERNAL_ERROR = '도구 실행 중 내부 오류가 발생했습니다'

const PRISMA_ERRORS = [
  Prisma.PrismaClientKnownRequestError,
  Prisma.PrismaClientUnknownRequestError,
  Prisma.PrismaClientValidationError,
  Prisma.PrismaClientInitializationError,
  Prisma.PrismaClientRustPanicError,
]

/**
 * 감사 행에 남길 오류 요약. 도메인 오류(ToolUserError)는 메시지, 그 밖은 `종류: 메시지`(마스킹은 audit.ts).
 * Prisma 오류는 메시지에 쿼리·인자가 섞이므로 종류·코드만 남긴다.
 */
export function isPrismaError(err: unknown): boolean {
  return PRISMA_ERRORS.some((C) => err instanceof C)
}

function errorSummary(err: unknown): string {
  if (err instanceof ToolUserError) return err.message
  if (isPrismaError(err)) {
    const code = (err as { code?: unknown }).code
    return `${(err as Error).name}${typeof code === 'string' ? ` ${code}` : ''}`
  }
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err)
}

/** 도구 호출 경로(MCP route·Slack router·agent-loop)의 사용자 노출 문구 — 도메인 오류만 원문, 나머지는 일반 문구. */
export function toolErrorMessage(err: unknown): string {
  if (err instanceof ToolUserError) return err.message
  // runTool 밖(결과 포맷 등)에서 난 오류 — runTool 안의 오류는 이미 로그를 남기고 ToolUserError로 바뀌어 온다.
  console.error('[tool] 내부 오류', maskSecrets(errorSummary(err)))
  return TOOL_INTERNAL_ERROR
}

/** 모든 도구 호출의 단일 관문: scope 검사 → 입력 검증 → 감사 행 생성 → 실행 → 결과 기록. */
export async function runTool(
  def: ToolDefinition,
  rawCtx: McpToolContext,
  rawArgs: Record<string, unknown>
): Promise<unknown> {
  // 요청자 무시 도구: 어떤 감사 경로(거부·오류 포함)보다 먼저 요청자를 비운다.
  let ctx = rawCtx
  let args = rawArgs
  if (def.ignoreRequester) {
    ctx = { ...rawCtx, requesterUserId: null, requesterSlackUserId: null }
    const { requesterSlackUserId: _drop, ...rest } = rawArgs
    args = rest
  }
  const base = {
    spaceId: ctx.spaceId,
    workId: ctx.workId,
    actor: ctx.actor,
    requesterUserId: ctx.requesterUserId,
    tool: def.name,
    args,
  }

  // 작업 자격 호출은 도구마다 호출 시점의 턴·에이전트·요청자 역할로 scope 를 다시 계산한다(MCP·프로세스 안 공통 관문).
  // 읽기 실패는 거부로 본다(fail closed).
  if (ctx.turnId) {
    let fresh: Awaited<ReturnType<typeof revalidateTurnScopes>> = null
    try {
      fresh = await revalidateTurnScopes(ctx.turnId)
    } catch (e) {
      console.error('[runTool] 작업 재검증 실패', maskSecrets(errorSummary(e)))
    }
    if (!fresh) {
      const err = new ToolUserError('작업이 끝났거나 권한이 바뀌어 도구를 실행할 수 없습니다')
      await startToolAudit({ ...base, outcome: 'denied', error: err.message }).catch(
        () => undefined
      )
      throw err
    }
    ctx = { ...ctx, scopes: fresh }
  }

  if (def.scope && !ctx.scopes.includes(def.scope)) {
    const err = new ToolScopeError(def.scope)
    // 거부는 실행이 없으므로 기록 실패가 거부 결과를 바꾸지 않는다.
    await startToolAudit({ ...base, outcome: 'denied', error: err.message }).catch(() => undefined)
    throw err
  }

  // Deck 도구는 Deck 활성 + 이용권이 있어야 한다. 조회 실패는 거부로 본다(fail closed, 턴 재검증과 같은 감사 경로).
  const deckKey = deckForScope(def.scope)
  if (deckKey) {
    const reason = await deckUnavailableReason(ctx.spaceId, deckKey).catch((e) => {
      console.error('[runTool] Deck 판정 실패', maskSecrets(errorSummary(e)))
      return TOOL_INTERNAL_ERROR
    })
    if (reason) {
      const err = new ToolUserError(reason)
      await startToolAudit({ ...base, outcome: 'denied', error: err.message }).catch(
        () => undefined
      )
      throw err
    }
  }

  // 승인 큐를 거치지 않는 쓰기는 신뢰할 수 없는 맥락에서 쓰지 못한다(scope 거부와 같은 감사 경로).
  if (ctx.untrustedContext && def.directWrite) {
    const err = new ToolUserError('신뢰할 수 없는 대화 맥락에서는 이 도구를 쓸 수 없습니다')
    await startToolAudit({ ...base, outcome: 'denied', error: err.message }).catch(() => undefined)
    throw err
  }

  // MCP SDK는 등록 스키마로 이미 검증하지만 agent-loop·router는 아니다 — 여기서 한 번 더 같은 스키마로 거른다.
  const parsed = z.object(def.inputSchema).safeParse(args)
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((i) => `${i.path.join('.') || '(입력)'}: ${i.message}`)
      .join('; ')
    const err = new ToolUserError(`입력값이 올바르지 않습니다 — ${detail}`)
    await startToolAudit({ ...base, outcome: 'denied', error: err.message }).catch(() => undefined)
    throw err
  }

  // 감사 행을 먼저 만든다. 못 만들면 AUDIT_UNAVAILABLE로 throw — 도구를 실행하지 않는다.
  const auditId = await startToolAudit(base)
  const started = Date.now()
  const finish = (outcome: 'ok' | 'error', error?: string) =>
    finishToolAudit(auditId, {
      outcome,
      error,
      durationMs: Date.now() - started,
      decryptedCredentialIds: ctx.decryptedCredentialIds,
    }).catch(() => undefined) // 계약상 throw하지 않지만, 결과 기록 실패가 실행 결과를 바꾸지 않게 한 번 더 막는다

  let result: unknown
  try {
    result = await def.execute(ctx, parsed.data)
  } catch (err) {
    await finish('error', errorSummary(err))
    if (err instanceof ToolUserError) throw err
    console.error(`[runTool] ${def.name} 내부 오류`, maskSecrets(errorSummary(err)))
    throw new ToolUserError(TOOL_INTERNAL_ERROR)
  }
  await finish('ok')
  return result
}
