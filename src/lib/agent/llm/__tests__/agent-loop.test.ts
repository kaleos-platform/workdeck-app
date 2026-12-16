/** @jest-environment node */
// runAgentLoop 훅: onUsage(응답별)·beforeCall(호출 직전)·afterCallError(응답 없는 실패).
import { buildAnthropicTools, runAgentLoop } from '../agent-loop'
import { deckUnavailableReason } from '@/lib/billing/entitlement'
import { runTool } from '@/lib/agent/tools/run-tool'

const mockCreate = jest.fn()
jest.mock('@anthropic-ai/sdk', () =>
  jest.fn().mockImplementation(() => ({ messages: { create: mockCreate } }))
)
jest.mock('@/lib/agent/tools', () => ({
  toolDefinitions: [
    { name: 'echo', description: 'e', inputSchema: {}, scope: undefined },
    { name: 'fin_read', description: 'f', inputSchema: {}, scope: 'finance:read' },
    { name: 'fin_list', description: 'f2', inputSchema: {}, scope: 'finance:read' },
    { name: 'ads_read', description: 'a', inputSchema: {}, scope: 'ads:read' },
    { name: 'meta_read', description: 'm', inputSchema: {}, scope: 'meta:read' },
  ],
}))
jest.mock('@/lib/billing/entitlement', () => ({
  deckForScope: jest.requireActual('@/lib/billing/entitlement').deckForScope,
  deckUnavailableReason: jest.fn().mockResolvedValue(null),
}))
jest.mock('@/lib/agent/tools/run-tool', () => ({
  runTool: jest.fn().mockResolvedValue({ ok: 1 }),
  toolErrorMessage: (e: unknown) => String(e),
}))

const ctx = { actor: { type: 'system', id: 's' }, scopes: [], untrustedContext: false } as never
const usage = { input_tokens: 10, output_tokens: 5 }
const toolUse = {
  stop_reason: 'tool_use',
  usage,
  content: [{ type: 'tool_use', id: 't1', name: 'echo', input: {} }],
}
const end = { stop_reason: 'end_turn', usage, content: [{ type: 'text', text: '끝' }] }
const base = { ctx, userText: 'hi', history: [] }

beforeEach(() => {
  mockCreate.mockReset()
  ;(runTool as jest.Mock).mockClear()
})

it('onUsage 가 응답마다(도구 실행 전에) 불린다', async () => {
  mockCreate.mockResolvedValueOnce(toolUse).mockResolvedValueOnce(end)
  const onUsage = jest.fn().mockResolvedValue('continue')
  const r = await runAgentLoop({ ...base, onUsage })
  expect(onUsage.mock.calls.map((c) => c[0].index)).toEqual([0, 1])
  expect(onUsage.mock.calls[0][0]).toMatchObject({ inputTokens: 10, outputTokens: 5 })
  expect(r.text).toBe('끝')
})

it("onUsage 가 'stop' 이면 도구를 실행하지 않는다", async () => {
  mockCreate.mockResolvedValueOnce(toolUse)
  const r = await runAgentLoop({ ...base, onUsage: async () => 'stop' })
  expect(runTool).not.toHaveBeenCalled()
  expect(r.text).toContain('멈췄습니다')
})

it('두 번째 호출이 throw 해도 첫 응답의 onUsage 는 이미 불렸다', async () => {
  mockCreate.mockResolvedValueOnce(toolUse).mockRejectedValueOnce(new Error('api down'))
  const onUsage = jest.fn().mockResolvedValue('continue')
  await expect(runAgentLoop({ ...base, onUsage })).rejects.toThrow('api down')
  expect(onUsage).toHaveBeenCalledTimes(1)
})

it('훅이 없으면 동작이 같다', async () => {
  mockCreate.mockResolvedValueOnce(end)
  expect((await runAgentLoop(base)).text).toBe('끝')
})

it("beforeCall 이 'stop' 이면 모델을 호출하지 않는다", async () => {
  const beforeCall = jest.fn().mockResolvedValue('stop')
  const r = await runAgentLoop({ ...base, beforeCall })
  expect(mockCreate).not.toHaveBeenCalled()
  expect(beforeCall).toHaveBeenCalledWith(0)
  expect(r.text).toContain('멈췄습니다')
})

it('beforeCall 은 호출마다(index 순서), 호출 직전에 불린다', async () => {
  const order: string[] = []
  mockCreate.mockImplementation(async () => {
    order.push('create')
    return order.filter((o) => o === 'create').length === 1 ? toolUse : end
  })
  await runAgentLoop({
    ...base,
    beforeCall: async (i) => {
      order.push(`before${i}`)
      return 'continue'
    },
  })
  expect(order).toEqual(['before0', 'create', 'before1', 'create'])
})

it('호출이 예외로 끝나면 afterCallError(index) 를 부르고 원래 예외를 올린다(훅 오류는 삼킨다)', async () => {
  mockCreate.mockRejectedValueOnce(new Error('timeout'))
  const afterCallError = jest.fn().mockRejectedValue(new Error('hook fail'))
  await expect(runAgentLoop({ ...base, afterCallError })).rejects.toThrow('timeout')
  expect(afterCallError).toHaveBeenCalledWith(0)
})

it('응답을 받았으면 afterCallError 는 부르지 않는다(onUsage 오류도 마찬가지)', async () => {
  mockCreate.mockResolvedValueOnce(end)
  const afterCallError = jest.fn()
  await expect(
    runAgentLoop({
      ...base,
      afterCallError,
      onUsage: async () => {
        throw new Error('db')
      },
    })
  ).rejects.toThrow('db')
  expect(afterCallError).not.toHaveBeenCalled()
})

describe('buildAnthropicTools Deck 필터', () => {
  const full = {
    spaceId: 'sp1',
    actor: { type: 'system', id: 's' },
    scopes: ['finance:read', 'ads:read', 'meta:read'],
    untrustedContext: false,
  } as never

  it('잠긴 Deck 도구만 빼고 OS·비Deck 도구는 유지, Deck 은 한 번만 판정한다', async () => {
    ;(deckUnavailableReason as jest.Mock).mockClear()
    ;(deckUnavailableReason as jest.Mock).mockImplementation(async (_s: string, key: string) =>
      key === 'finance' ? '구독 필요' : null
    )
    const names = (await buildAnthropicTools(full)).map((t) => t.name)
    expect(names).toEqual(['echo', 'ads_read', 'meta_read'])
    const keys = (deckUnavailableReason as jest.Mock).mock.calls.map((c) => c[1]).sort()
    expect(keys).toEqual(['coupang-ads', 'finance'])
    ;(deckUnavailableReason as jest.Mock).mockResolvedValue(null)
  })

  it('scope 밖 Deck 은 판정하지 않는다', async () => {
    ;(deckUnavailableReason as jest.Mock).mockClear()
    await buildAnthropicTools({ ...(full as object), scopes: ['meta:read'] } as never)
    expect(deckUnavailableReason).not.toHaveBeenCalled()
  })
})
