import type { z } from 'zod'
import type { Prisma } from '@/generated/prisma/client'
import type { SpaceMemberRole } from '@/lib/api-helpers'
import type { Actor, Scope } from '@/lib/agent/identity/principal'

export type WriteScope = Extract<Scope, `${string}:write`>

// 승인 큐 액션의 실행 컨텍스트 — 항상 spaceId 스코프.
export interface ActionExecContext {
  spaceId: string
  // 제안한 원래 행위자(구성원 User.id, 에이전트·연동 계정 SpaceAgent.id, 'workdeck-agent' 등). User FK로 쓰지 말 것.
  actor: Actor
  // 요청자(작업을 시킨 구성원 User.id). 미확인이면 null.
  requesterUserId: string | null
  // 제안의 workId. 레거시(null) 액션은 `act_<actionId>`.
  workId: string
  // 승인한 구성원 User.id — execute 시점에만 채워진다. User FK가 필요한 곳은 이 값을 쓴다.
  deciderId?: string
  // AgentPendingAction.id — execute 시점에만 채워진다(validateCreate/snapshot 시점엔 아직 없음).
  // CoupangWriteJob.actionId 같은 멱등 FK에 쓴다.
  actionId?: string
  // 제안 시점에 captureBaseVersion 이 만든 대상 버전 — execute 시점에만 채워진다(null 이면 확인하지 않는다).
  baseVersion?: string | null
  // 실행 중 복호화한 자격증명 id를 push한다 → 실행 감사 행.
  decryptedCredentialIds: string[]
  // 제안에 쓰인 AgentToken.id(없으면 토큰 없이 만든 제안) — execute 시점에만 채워진다.
  actorTokenId?: string | null
  // 쓰기 권한으로 승인 없이 바로 실행 중인지 — 결과물에 자동 생성 표시를 남길 때 쓴다.
  autoExecuted?: boolean
  // 제안한 에이전트 이름 — autoExecuted 일 때만 채워진다.
  actorName?: string
  // 제안 출처(AgentPendingAction.source) — 출처에 따라 실행 조건이 달라지는 액션(문의 보류 중 답장)이 본다.
  source?: PendingActionDraft['source']
}

/**
 * 액션 정의 — 승인 큐에 쌓이는 write 액션의 단일 소스.
 * MCP write tool·워크덱 에이전트가 createPendingAction으로 큐에 넣고,
 * 승인 시 execute가 실제 DB 변경을 수행한다.
 *
 * 규약:
 *  - execute는 승인(APPROVED 전이 성공) 이후에만 호출된다. 절대 즉시 mutate 금지.
 *  - snapshot은 실행 전 상태를 캡처(diff·감사용). 실패해도 액션 생성은 진행.
 *  - execute는 순수 도메인 로직 재사용(route 핸들러가 아니라 추출된 spaceId-우선 함수).
 */
export interface ActionDefinition<TParams = Record<string, unknown>> {
  actionType: string // "{deck}.{대상}.{동사}", 예 "finance.transaction.reclassify"
  deckKey: string // "finance" | "seller-hub" | "coupang-ads"
  title: string // 한국어 — 승인 UI 제목
  paramsSchema: z.ZodType<TParams>
  requiredRole: SpaceMemberRole // 승인에 필요한 최소 역할 (기본 ADMIN)
  /** 승인 유효기간(시간). 미지정 시 기본 72. 실판매가를 바꾸는 액션은 짧게 둔다. */
  expiryHours?: number
  /**
   * 지출 금액(원) — 돈이 나가는 액션만 정의한다(광고 예산 증액·결제 등).
   * Space.approvalLimitKrw 를 넘으면 지출 제안으로 보고 OWNER 만 승인할 수 있다.
   * null 을 반환하면 이번 요청은 지출이 아니다.
   */
  spendKrw?: (params: TParams) => number | null
  /**
   * 실행이 실패하면 외부·DB 변경이 전혀 남지 않는 액션만 true(예: 단일 DB 트랜잭션).
   * true 면 FAILED 로 끝난 같은 내용의 제안을 멱등 키에 막히지 않고 다시 만들 수 있다.
   */
  retryableAfterFailure?: boolean
  /**
   * true 면 웹 상세에서 전문을 본 단건 승인만 받는다. Slack 버튼·일괄 승인은 전문을 보여주지 못한다.
   * 거절은 막지 않는다.
   */
  requiresWebReview?: (params: TParams) => boolean
  /** 이 액션이 속한 업무의 쓰기 scope. 에이전트·연동 계정이 이 scope 를 가져야 제안할 수 있고, 바로 실행 게이트도 이 scope 를 본다. */
  scope: WriteScope
  /**
   * 밖으로 나가는 쓰기(외부 서비스 반영·발행·외부 API·광고·분류 규칙처럼 이후 동작에 영향)면 true — 쓰기 권한이 있어도
   * 승인 대기. 생략(false)이면 워크덱 안에서 끝나고 고칠 수 있는 작업이라 쓰기 권한 + 부여자 기록이 있으면 바로 실행한다.
   * 파라미터에 따라 달라지면 함수로 둔다(예: finance 재분류는 학습(learn !== false)일 때만 외부).
   */
  external?: boolean | ((params: TParams) => boolean)
  /** Slack 승인 알림에 [수정] URL 버튼으로 붙일 앱 경로(예 `/d/inquiry/c/<id>`). null 이면 버튼 없음. */
  reviewUrl?: (params: TParams, ctx: { spaceId: string }) => string | null
  /**
   * Slack 승인 알림의 "요청 파라미터" 블록을 대신할 Block Kit 블록. 서버가 DB 를 다시 읽어 만든다(params 에 본문을 넣지 않는 액션용).
   * null 을 반환하거나 throw 하면 기본 "요청 파라미터" 블록을 쓴다. section text 3000자 한도는 구현이 지킨다.
   */
  slackDetailBlocks?: (params: TParams, ctx: { spaceId: string }) => Promise<unknown[] | null>
  /** Slack 승인 알림을 댓글로 달 메시지 좌표. 알림 채널이 같을 때만 thread_ts 로 쓴다. null·throw 면 최상위 게시. */
  slackThread?: (
    params: TParams,
    ctx: { spaceId: string }
  ) => Promise<{ channelId: string; ts: string } | null>
  /** Slack 알림 채널 kind. 해당 kind 채널이 없으면 'approvals' 로 폴백한다. */
  slackChannelKind?: string
  /** 실행 결과에서 확인 링크를 만든다(자동 실행 응답용). */
  resultUrl?: (result: unknown, ctx: { spaceId: string }) => string | null
  // 생성 시점 가드 (선택) — throw하면 액션 생성 자체가 거부된다.
  // snapshot과 달리 실패해도 생성이 진행되지 않는다 — 사람이 실행 불가능한
  // 액션(예: 연동 안 된 space)을 승인 큐에서 보는 사고를 막는다.
  validateCreate?: (ctx: ActionExecContext, params: TParams) => Promise<void>
  // 생성 직전 잠금 가드 (선택) — 정의돼 있으면 createPendingAction 이 action INSERT 를 트랜잭션 안에서
  // 이 함수 다음에 실행한다. 도메인 행을 잠가(FOR UPDATE) validateCreate 와 INSERT 사이의 상태 변경을 막는다. throw 하면 생성이 거부된다.
  lockCreate?: (
    tx: Prisma.TransactionClient,
    ctx: ActionExecContext,
    params: TParams,
    meta: { skipNotify: boolean }
  ) => Promise<void>
  // 제안 시점의 대상 버전(선택) — baseVersion 으로 저장되고, 실행 트랜잭션 안에서 현재 값과 다르면 StaleBaseVersionError.
  // 실패(throw)하면 제안 생성을 거부한다(버전 없이 쓰기 제안이 생기지 않게).
  captureBaseVersion?: (
    ctx: ActionExecContext,
    params: TParams,
    db?: Prisma.TransactionClient
  ) => Promise<string | null>
  // 실행 전 상태 스냅샷 (선택) — beforeState로 저장된다.
  // db 가 오면 그 트랜잭션 안에서만 읽는다(captureBaseVersion 과 같은 스냅숏).
  snapshot?: (
    ctx: ActionExecContext,
    params: TParams,
    db?: Prisma.TransactionClient
  ) => Promise<unknown>
  // 승인 후 실제 변경 수행 — 반환값은 result로 저장된다.
  execute: (ctx: ActionExecContext, params: TParams) => Promise<unknown>
  /**
   * 쓰기 전체를 주어진 트랜잭션 안에서 끝내는 실행 본문(선택). 작업 자격(turn:) 바로 실행은 이것을 선언한 내부 액션만
   * 게이트 트랜잭션 안에서 실행한다 — 게이트 통과 뒤 취소·강등·자격 폐기가 쓰기 사이에 끼어들 수 없다.
   * 이 본문은 외부 호출(HTTP 등)을 하지 않고 도메인 행을 잠금 순서의 맨 끝에서 잠가야 한다. execute 는 이것을 트랜잭션으로 감싼다.
   */
  executeInTx?: (
    tx: Prisma.TransactionClient,
    ctx: ActionExecContext,
    params: TParams
  ) => Promise<unknown>
}

// createPendingAction 입력.
export interface PendingActionDraft {
  spaceId: string
  actionType: string
  params: unknown // paramsSchema로 검증됨
  summary: string
  source: 'MCP' | 'WORKDECK_AGENT' | 'WEB' | 'SYSTEM'
  actor: Actor
  requesterUserId?: string | null
  requesterSlackUserId?: string | null
  workId?: string | null
  actorTokenId?: string | null
  // MCP principal 이 인증한 구성원(연동 계정 바로 실행의 결정자). Slack 요청자 해석값이 아니다.
  authenticatedUserId?: string | null
  idempotencyKey?: string
  // true 면 Slack 승인 알림을 보내지 않는다 — 생성 직후 같은 요청자가 웹에서 바로 승인하는 경로용
  skipNotify?: boolean
}

// createPendingAction 반환 — MCP write tool이 그대로 노출한다.
export interface PendingActionResult {
  status: 'pending_approval' | 'executing' | 'executed' | 'failed' | 'expired' | 'rejected'
  actionId: string
  approvalUrl: string
  expiresAt: string // ISO
  // 자동 실행으로 끝난 경우
  resultUrl?: string | null
  result?: unknown
  error?: string
  // 바로 실행 대상이었지만 승인 대기로 남은 사유
  autoExecuteSkipped?: string
}
