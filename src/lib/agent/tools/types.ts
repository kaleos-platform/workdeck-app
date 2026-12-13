import type { z } from 'zod'
import type { Actor, Scope } from '@/lib/agent/identity/principal'

// tool의 부수효과 성격 — read(조회) / write(변경 제안: 승인 큐 경유).
export type ToolMode = 'read' | 'write'

/**
 * tool executor에 주입되는 실행 컨텍스트. 도구는 spaceId만으로 데이터를 찾는다
 * (User → Space 재추론 금지: 두 Space에 속한 구성원·에이전트에서 다른 Space가 섞인다).
 */
export interface McpToolContext {
  spaceId: string
  actor: Actor
  scopes: readonly Scope[]
  workId: string
  requesterUserId: string | null
  requesterSlackUserId: string | null
  // MCP principal 이 인증한 구성원 User.id(연동 계정 OAuth 세션). Slack 요청자 해석값(requesterUserId)과 달리
  // 바로 실행의 결정자로 쓸 수 있는 유일한 값 — buildToolContext 만 채운다.
  authenticatedUserId?: string
  decryptedCredentialIds: string[]
  // 에이전트 토큰 호출이면 AgentToken.id. 제안에 저장해 승인 실행 때 토큰 폐기를 재확인한다.
  actorTokenId?: string
  // 신뢰할 수 없는 대화 맥락(외부 발신자·Slack Connect 등)의 작업 — directWrite 도구를 막고 쓰기는 승인 큐만 거친다.
  untrustedContext?: boolean
  // 작업 자격으로 도는 호출이면 AgentTurn.id — runTool 이 도구 호출마다 턴·에이전트·요청자 역할을 다시 읽어 scope 를 다시 계산한다.
  turnId?: string
}

/**
 * MCP tool 정의 단일 소스.
 * inputSchema는 registerTool에 그대로 넘길 raw shape(z.object로 감싸지 않음).
 * execute는 순수 데이터를 반환하고, 실패는 throw로 신호한다.
 */
export interface ToolDefinition {
  name: string // {deck}_{동사}_{대상} 규약
  description: string // 한국어
  inputSchema: z.ZodRawShape
  mode: ToolMode
  scope: Scope | null // null은 whoami·slack_post(업무 쓰기 scope 보유 여부를 execute 가 검사)만 — scope-contract 테스트가 강제
  // true면 runTool 이 감사 행을 쓰기 전에 요청자(requesterUserId·requesterSlackUserId)를 비운다 — 위조 가능한 요청자 메타를 남기지 않는 도구(feedback_submit).
  ignoreRequester?: true
  // true면 승인 큐를 거치지 않고 바로 쓰는 도구(slack_post·feedback_submit·sc_request_post) — 신뢰할 수 없는 맥락에서는 runTool 이 거부한다.
  directWrite?: true
  execute: (ctx: McpToolContext, params: Record<string, unknown>) => Promise<unknown>
}
