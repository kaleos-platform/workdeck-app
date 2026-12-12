// @jest-environment node
// runTool의 감사 기록(ToolAuditLog)은 이 테스트의 관심 밖 — DB 없이 통과하도록 대체한다.
jest.mock('@/lib/agent/audit', () => ({
  AUDIT_UNAVAILABLE: '감사 기록을 남길 수 없어 실행하지 않았습니다',
  startToolAudit: async () => 'aud_test',
  finishToolAudit: async () => undefined,
  maskSecrets: (s: string) => s,
}))
import { runAgentLoop } from '../llm/agent-loop'
import { toolDefinitions } from '@/lib/agent/tools'
import { systemToolContext } from '@/lib/agent/tools/run-tool'

// Anthropic SDK mock — new Anthropic() 인스턴스의 messages.create를 통제한다.
// (실 API 호출 금지.)
const mockCreate = jest.fn()
jest.mock('@anthropic-ai/sdk', () => {
  return jest.fn().mockImplementation(() => ({
    messages: { create: mockCreate },
  }))
})

// tool 레지스트리 — kpi(read) + trigger(write) 스텁.
jest.mock('@/lib/agent/tools', () => {
  const kpiExec = jest.fn(async () => ({ adCost: 1000, revenue: 5000 }))
  const writeExec = jest.fn(async () => ({
    status: 'pending_approval',
    approvalUrl: 'https://x/approvals?action=a1',
  }))
  return {
    toolDefinitions: [
      { name: 'ads_get_kpi', description: 'kpi', inputSchema: {}, mode: 'read', execute: kpiExec },
      {
        name: 'ads_trigger_analysis',
        description: 'analysis',
        inputSchema: {},
        mode: 'write',
        execute: writeExec,
      },
      {
        name: 'ads_list_campaigns',
        description: 'list',
        inputSchema: { search: jest.requireActual<typeof import('zod')>('zod').z.string().max(5) },
        mode: 'read',
        execute: jest.fn(),
      },
      {
        name: 'slack_post',
        description: 'slack',
        inputSchema: {},
        mode: 'write',
        scope: null,
        execute: jest.fn(),
      },
    ],
  }
})

function execOf(name: string): jest.Mock {
  return toolDefinitions.find((d) => d.name === name)!.execute as unknown as jest.Mock
}

// messages 배열에서 tool_result 블록을 담은 user 메시지를 찾는다.
// (runAgentLoop이 배열을 참조로 계속 변형하므로 인덱스 위치가 아니라 내용으로 찾는다.)
type AnyMsg = { role: string; content: unknown }
function findToolResultMsg(msgs: AnyMsg[]): AnyMsg & { content: Array<Record<string, unknown>> } {
  const found = msgs.find(
    (m) =>
      m.role === 'user' &&
      Array.isArray(m.content) &&
      (m.content[0] as Record<string, unknown> | undefined)?.type === 'tool_result'
  )
  return found as AnyMsg & { content: Array<Record<string, unknown>> }
}

const baseArgs = { ctx: systemToolContext('space-1'), userText: '광고 상태 알려줘', history: [] }

describe('runAgentLoop', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  test('tool_use 1회 후 end_turn 정상 왕복', async () => {
    // 1차: kpi tool 호출. 2차: 최종 텍스트.
    mockCreate
      .mockResolvedValueOnce({
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: 'tu1', name: 'ads_get_kpi', input: {} }],
        usage: { input_tokens: 100, output_tokens: 20 },
      })
      .mockResolvedValueOnce({
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: '광고비는 1000원입니다.' }],
        usage: { input_tokens: 150, output_tokens: 30 },
      })

    const r = await runAgentLoop(baseArgs)
    expect(execOf('ads_get_kpi')).toHaveBeenCalledTimes(1)
    expect(r.text).toBe('광고비는 1000원입니다.')
    expect(execOf('ads_get_kpi')).toHaveBeenCalledWith(baseArgs.ctx, {})
    // 누적 usage.
    expect(r.usage.inputTokens).toBe(250)
    expect(r.usage.outputTokens).toBe(50)
    // tool_result가 단일 user 메시지로 반환됐는지(messages 배열은 참조로 계속 변형되므로
    // 마지막 위치가 아니라 tool_result를 담은 user 메시지를 찾아 검증).
    const msgs = mockCreate.mock.calls[1][0].messages
    const toolResultMsg = findToolResultMsg(msgs)
    expect(toolResultMsg).toBeDefined()
    expect(toolResultMsg.role).toBe('user')
    expect(toolResultMsg.content[0].type).toBe('tool_result')
  })

  test('내장 에이전트에는 slack_post 를 노출하지 않는다(actor=system)', async () => {
    mockCreate.mockResolvedValueOnce({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'ok' }],
      usage: { input_tokens: 1, output_tokens: 1 },
    })

    await runAgentLoop(baseArgs)
    const names = (mockCreate.mock.calls[0][0].tools as Array<{ name: string }>).map((t) => t.name)
    expect(names).toEqual(['ads_get_kpi', 'ads_trigger_analysis', 'ads_list_campaigns'])
  })

  test('8 iteration 초과 → 폴백 텍스트', async () => {
    // 매번 tool_use만 반환해 종료되지 않게 한다.
    mockCreate.mockResolvedValue({
      stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: 'tu', name: 'ads_get_kpi', input: {} }],
      usage: { input_tokens: 10, output_tokens: 5 },
    })

    const r = await runAgentLoop(baseArgs)
    expect(r.text).toContain('너무 복잡')
    // 정확히 8회 API 호출.
    expect(mockCreate).toHaveBeenCalledTimes(8)
  })

  test('write tool 결과(pending)가 tool_result로 반환됨', async () => {
    mockCreate
      .mockResolvedValueOnce({
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: 'tw', name: 'ads_trigger_analysis', input: {} }],
        usage: { input_tokens: 100, output_tokens: 20 },
      })
      .mockResolvedValueOnce({
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: '승인 대기 등록됨' }],
        usage: { input_tokens: 120, output_tokens: 25 },
      })

    const r = await runAgentLoop(baseArgs)
    expect(execOf('ads_trigger_analysis')).toHaveBeenCalledTimes(1)
    const toolResultMsg = findToolResultMsg(mockCreate.mock.calls[1][0].messages)
    const resultContent = toolResultMsg.content[0].content as string
    expect(resultContent).toContain('pending_approval')
    expect(resultContent).toContain('approvalUrl')
    expect(r.text).toBe('승인 대기 등록됨')
  })

  test('스키마에 맞지 않는 입력(최대 길이 초과)은 실행하지 않고 is_error로 돌려준다', async () => {
    mockCreate
      .mockResolvedValueOnce({
        stop_reason: 'tool_use',
        content: [
          {
            type: 'tool_use',
            id: 'tv',
            name: 'ads_list_campaigns',
            input: { search: 'x'.repeat(6) },
          },
        ],
        usage: { input_tokens: 10, output_tokens: 5 },
      })
      .mockResolvedValueOnce({
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: '다시 시도' }],
        usage: { input_tokens: 12, output_tokens: 6 },
      })

    await runAgentLoop(baseArgs)
    expect(execOf('ads_list_campaigns')).not.toHaveBeenCalled()
    const result = findToolResultMsg(mockCreate.mock.calls[1][0].messages).content[0]
    expect(result.is_error).toBe(true)
    expect(result.content).toContain('입력값이 올바르지 않습니다')
  })

  test('알 수 없는 tool → is_error tool_result', async () => {
    mockCreate
      .mockResolvedValueOnce({
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: 'tx', name: 'nonexistent_tool', input: {} }],
        usage: { input_tokens: 10, output_tokens: 5 },
      })
      .mockResolvedValueOnce({
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: '처리했습니다' }],
        usage: { input_tokens: 12, output_tokens: 6 },
      })

    await runAgentLoop(baseArgs)
    const toolResultMsg = findToolResultMsg(mockCreate.mock.calls[1][0].messages)
    expect(toolResultMsg.content[0].is_error).toBe(true)
  })
  it('persona 가 system 앞부분, 승인 안내 줄 유지; images 블록; model 우선; signal 전달', async () => {
    mockCreate.mockResolvedValue({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: '끝' }],
      usage: { input_tokens: 1, output_tokens: 1 },
    })
    const signal = new AbortController().signal
    const r = await runAgentLoop({
      ...baseArgs,
      persona: '나는 에밀리',
      model: 'claude-custom',
      images: [{ mediaType: 'image/png', base64: 'AAA' }],
      signal,
    })
    const [body, opts] = mockCreate.mock.calls[0]
    expect(body.system.startsWith('나는 에밀리')).toBe(true)
    expect(body.system).toContain('승인 대기 큐에 등록')
    expect(body.model).toBe('claude-custom')
    expect(r.model).toBe('claude-custom')
    expect(body.messages[0].content).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA' } },
      { type: 'text', text: '광고 상태 알려줘' },
    ])
    expect(opts).toEqual({ signal })
  })
})

describe('runAgentLoop — onUsage', () => {
  const toolUse = {
    stop_reason: 'tool_use',
    content: [{ type: 'tool_use', id: 'tu1', name: 'ads_get_kpi', input: {} }],
    usage: { input_tokens: 100, output_tokens: 20 },
  }
  const endTurn = {
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: '끝' }],
    usage: { input_tokens: 7, output_tokens: 3 },
  }
  beforeEach(() => {
    jest.clearAllMocks()
  })

  test('응답마다 index·토큰·모델과 함께 불린다', async () => {
    mockCreate.mockResolvedValueOnce(toolUse).mockResolvedValueOnce(endTurn)
    const onUsage = jest.fn(async () => 'continue' as const)
    const r = await runAgentLoop({ ...baseArgs, model: 'm-x', onUsage })
    expect(onUsage.mock.calls).toEqual([
      [{ index: 0, inputTokens: 100, outputTokens: 20, model: 'm-x' }],
      [{ index: 1, inputTokens: 7, outputTokens: 3, model: 'm-x' }],
    ])
    expect(r.usage).toEqual({ inputTokens: 107, outputTokens: 23 })
  })

  test("'stop' 이면 도구를 실행하지 않고 안내 문구를 반환한다", async () => {
    mockCreate.mockResolvedValueOnce(toolUse)
    const r = await runAgentLoop({ ...baseArgs, onUsage: async () => 'stop' })
    expect(execOf('ads_get_kpi')).not.toHaveBeenCalled()
    expect(r.text).toContain('멈췄습니다')
    expect(mockCreate).toHaveBeenCalledTimes(1)
  })

  test('두 번째 호출이 throw 해도 첫 응답의 onUsage 는 이미 불렸다', async () => {
    mockCreate.mockResolvedValueOnce(toolUse).mockRejectedValueOnce(new Error('boom'))
    const onUsage = jest.fn(async () => 'continue' as const)
    await expect(runAgentLoop({ ...baseArgs, onUsage })).rejects.toThrow('boom')
    expect(onUsage).toHaveBeenCalledTimes(1)
  })
})
