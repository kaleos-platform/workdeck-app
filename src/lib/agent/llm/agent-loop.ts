import Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'
import { toolDefinitions } from '@/lib/agent/tools'
import type { McpToolContext, ToolDefinition } from '@/lib/agent/tools'
import { canPostSlack } from '@/lib/agent/identity/principal'
import { runTool, toolErrorMessage } from '@/lib/agent/tools/run-tool'
import { deckForScope, deckUnavailableReason } from '@/lib/billing/entitlement'
import type { ConversationTurn } from './conversation'
import { resolveModel } from './model'

/**
 * workdeck 에이전트 LLM 루프 — Anthropic SDK 수동 tool_use 루프.
 *
 * 규약:
 *  - 모델: claude-opus-4-8 (env WORKDECK_AGENT_MODEL로 오버라이드). 날짜 접미사 금지.
 *  - temperature/top_p/top_k/thinking 파라미터 전송 금지(opus-4-8에서 400 또는 불필요).
 *  - tool 스키마: zod 4의 z.toJSONSchema로 네이티브 변환(Anthropic tool = { name, description, input_schema }).
 *  - stop_reason === "tool_use"면 모든 tool_use 블록을 실행하고 tool_result 전부를 단일 user 메시지로 반환.
 *  - 최대 8 iteration. 초과 시 폴백 텍스트.
 *  - tool ctx는 MCP와 같은 McpToolContext(내장 에이전트 actor=system). ctx.scopes 밖의 도구는 모델에 노출하지 않는다
 *    (내장 에이전트는 actor=system 이라 승인 큐를 거치지 않는 slack_post가 빠진다 — 노출되는 write는 승인 큐 경유).
 */

const MAX_ITERATIONS = 8
const MAX_TOKENS = 8192

// zod raw shape → Anthropic input_schema(JSON Schema object).
function toInputSchema(def: ToolDefinition): Record<string, unknown> {
  return z.toJSONSchema(z.object(def.inputSchema)) as Record<string, unknown>
}

// ctx.scopes로 쓸 수 있는 도구만 Anthropic tool 배열로 변환(scope 밖 도구는 runTool도 거부한다).
// 이용권이 없거나 꺼진 Deck 의 도구는 목록에서 뺀다(runTool 도 거부) — Deck 마다 한 번만 판정한다.
export async function buildAnthropicTools(ctx: McpToolContext): Promise<Anthropic.Tool[]> {
  const unavailable = new Set<string>()
  const deckKeys = new Set(
    toolDefinitions
      .filter((d) => d.scope && ctx.scopes.includes(d.scope))
      .map((d) => deckForScope(d.scope))
  )
  for (const key of deckKeys) {
    if (!key) continue
    // 조회 실패는 그 Deck 만 뺀다(fail closed) — Deck 과 무관한 대화까지 실패시키지 않는다.
    const reason = await deckUnavailableReason(ctx.spaceId, key).catch((e) => {
      console.error('[agent-loop] Deck 판정 실패', key, e instanceof Error ? e.name : typeof e)
      return 'error'
    })
    if (reason) unavailable.add(key)
  }
  return (
    toolDefinitions
      // slack_post 의 canPostSlack 은 untrusted 에서도 막는다(MCP 경로) — 아래 directWrite 필터와 겹친다.
      .filter((def) =>
        def.scope ? ctx.scopes.includes(def.scope) : def.name !== 'slack_post' || canPostSlack(ctx)
      )
      .filter((def) => {
        const key = deckForScope(def.scope)
        return !key || !unavailable.has(key)
      })
      // 신뢰할 수 없는 맥락에서는 승인 큐를 거치지 않는 쓰기 도구를 모델에 보이지 않는다(runTool 도 거부).
      .filter((def) => !(ctx.untrustedContext && def.directWrite))
      // feedback_submit 은 에이전트·연동 계정 전용 — 내장 에이전트(system)에 노출하면 항상 거부된다.
      .filter((def) => def.name !== 'feedback_submit' || ctx.actor.type !== 'system')
      .map((def) => ({
        name: def.name,
        description: def.description,
        input_schema: toInputSchema(def) as Anthropic.Tool.InputSchema,
      }))
  )
}

function buildSystemPrompt(persona?: string | null): string {
  const base = [
    '당신은 워크덱(Workdeck) 비즈니스 어시스턴트입니다. 사용자는 Slack에서 당신을 멘션해 질문합니다.',
    '워크덱은 재무 관리·브랜드 운영(재고/발주)·쿠팡 광고 등 여러 업무 카드(deck)를 제공합니다.',
    '사용 가능한 데이터와 기능은 제공된 도구(tool)로 파악하세요. 어떤 카드가 활성화됐는지 확실치 않으면 whoami 도구로 확인하세요.',
    '답변은 Slack 메시지에 맞게 간결하게, 반드시 한국어로 작성하세요. 불필요한 서론 없이 핵심부터 전달합니다.',
    '조회(read) 도구는 즉시 실행되지만, 변경(write) 도구는 즉시 반영되지 않고 승인 대기 큐에 등록됩니다.',
    '변경 요청 도구를 사용하면 결과에 승인 대기 상태와 승인 URL(approvalUrl)이 포함됩니다. 이 경우 "승인 대기 큐에 등록했으며 관리자 승인 후 반영된다"는 점과 승인 URL을 사용자에게 안내하세요.',
    '금액은 원 단위로, 날짜는 이해하기 쉽게 표기하세요. 데이터가 없으면 없다고 솔직히 답하세요.',
  ].join('\n')
  const p = persona?.trim()
  return p ? `${p}\n\n${base}` : base
}

export interface AgentLoopResult {
  text: string
  usage: { inputTokens: number; outputTokens: number }
  model: string
}

export interface RunAgentLoopArgs {
  ctx: McpToolContext // 도구 실행 컨텍스트(spaceId·actor·scopes)
  userText: string
  history: ConversationTurn[]
  persona?: string | null // 시스템 프롬프트 앞에 붙는 에이전트 페르소나
  model?: string | null // 에이전트별 모델(없으면 env/기본값)
  images?: Array<{ mediaType: string; base64: string }> // 이번 발화에 첨부된 이미지
  signal?: AbortSignal
  /**
   * 모델 응답을 받을 때마다(도구 실행 전) 호출된다. 사용량을 응답별로 기록하는 데 쓴다.
   * 'stop' 을 돌려주면 도구를 실행하지 않고 루프를 끝낸다.
   */
  onUsage?: (u: {
    index: number
    inputTokens: number
    outputTokens: number
    model: string
  }) => Promise<'continue' | 'stop'>
  /**
   * 모델 호출(messages.create) 직전에 부른다(index = 응답 번호). 'stop' 이면 호출하지 않고 루프를 끝낸다.
   * 호출 상태를 내구성 있게 남기는 데 쓴다(크레딧 원장).
   */
  beforeCall?: (index: number) => Promise<'continue' | 'stop'>
  /** messages.create 가 예외로 끝나(응답 없음) 호출이 확정되지 않았을 때 부른다. 이 훅의 오류는 원래 예외를 가리지 않는다. */
  afterCallError?: (index: number) => Promise<void>
}

// name → ToolDefinition 조회맵.
const toolByName = new Map<string, ToolDefinition>(toolDefinitions.map((d) => [d.name, d]))

/**
 * LLM 루프 실행. history(이전 대화 턴) + 이번 사용자 발화로 대화를 구성하고,
 * tool_use가 없을 때까지 최대 8회 반복한다. 누적 usage와 최종 텍스트를 반환한다.
 */
export async function runAgentLoop(args: RunAgentLoopArgs): Promise<AgentLoopResult> {
  const client = new Anthropic() // ANTHROPIC_API_KEY 환경변수 사용
  const model = resolveModel(args.model)
  const tools = await buildAnthropicTools(args.ctx)

  const messages: Anthropic.MessageParam[] = [
    ...args.history.map((t) => ({ role: t.role, content: t.content })),
    {
      role: 'user' as const,
      content: args.images?.length
        ? [
            ...args.images.map((im) => ({
              type: 'image' as const,
              source: {
                type: 'base64' as const,
                media_type: im.mediaType as 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp',
                data: im.base64,
              },
            })),
            { type: 'text' as const, text: args.userText },
          ]
        : args.userText,
    },
  ]

  let inputTokens = 0
  let outputTokens = 0

  for (let i = 0; i < MAX_ITERATIONS; i++) {
    if ((await args.beforeCall?.(i)) === 'stop') {
      return {
        text: '작업이 끝났거나 크레딧이 부족해 멈췄습니다.',
        usage: { inputTokens, outputTokens },
        model,
      }
    }
    let response: Anthropic.Message
    try {
      response = await client.messages.create(
        {
          model,
          max_tokens: MAX_TOKENS,
          system: buildSystemPrompt(args.persona),
          tools,
          messages,
        },
        { signal: args.signal }
      )
    } catch (err) {
      await args.afterCallError?.(i).catch(() => {})
      throw err
    }
    inputTokens += response.usage.input_tokens
    outputTokens += response.usage.output_tokens
    const verdict = await args.onUsage?.({
      index: i,
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
      model,
    })

    // 어시스턴트 응답(전체 content)을 히스토리에 추가 — tool_use 블록 보존 필수.
    messages.push({ role: 'assistant', content: response.content })

    if (response.stop_reason !== 'tool_use') {
      // 종료(end_turn 등) — 텍스트 블록만 모아 반환.
      const text = extractText(response.content)
      return {
        text: text || '죄송합니다. 답변을 생성하지 못했습니다.',
        usage: { inputTokens, outputTokens },
        model,
      }
    }

    if (verdict === 'stop') {
      return {
        text: '작업이 끝났거나 크레딧이 부족해 멈췄습니다.',
        usage: { inputTokens, outputTokens },
        model,
      }
    }

    // tool_use 블록 전부 실행 → tool_result 전부를 단일 user 메시지로 반환.
    const toolUses = response.content.filter(
      (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use'
    )
    const toolResults: Anthropic.ToolResultBlockParam[] = []
    for (const tu of toolUses) {
      const def = toolByName.get(tu.name)
      if (!def) {
        toolResults.push({
          type: 'tool_result',
          tool_use_id: tu.id,
          content: `알 수 없는 도구입니다: ${tu.name}`,
          is_error: true,
        })
        continue
      }
      try {
        const result = await runTool(def, args.ctx, (tu.input ?? {}) as Record<string, unknown>)
        toolResults.push({
          type: 'tool_result',
          tool_use_id: tu.id,
          content: JSON.stringify(result ?? null),
        })
      } catch (err) {
        toolResults.push({
          type: 'tool_result',
          tool_use_id: tu.id,
          content: toolErrorMessage(err),
          is_error: true,
        })
      }
    }
    messages.push({ role: 'user', content: toolResults })
  }

  // 8회 초과 — 폴백.
  return {
    text: '작업이 너무 복잡합니다. 질문을 나눠서 다시 시도해주세요.',
    usage: { inputTokens, outputTokens },
    model,
  }
}

function extractText(content: Anthropic.ContentBlock[]): string {
  return content
    .filter((b): b is Anthropic.TextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim()
}
