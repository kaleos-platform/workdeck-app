/** @jest-environment node */
// 사용량 기록이 재시도 뒤에도 실패하면 실제 runAgentLoop 를 거쳐 턴이 실패(ok:false)로 끝나야 한다 — 미기록 비용이 성공 턴으로 남지 않게.
import { runWorkdeckTurn } from '../workdeck-executor'
import type { StartedTurn } from '../queue'
import { checkAndIncrementUsage, recordResponseUsage } from '@/lib/agent/llm/usage'
import { appendConversation } from '@/lib/agent/llm/conversation'
import { prisma } from '@/lib/prisma'

const mockCreate = jest.fn()
jest.mock('@anthropic-ai/sdk', () =>
  jest.fn().mockImplementation(() => ({ messages: { create: mockCreate } }))
)
jest.mock('@/lib/agent/tools', () => ({ toolDefinitions: [] }))
jest.mock('@/lib/prisma', () => ({
  prisma: { spaceMember: { findUnique: jest.fn() }, agentTurn: { findUnique: jest.fn() } },
}))
jest.mock('@/lib/slack/token-crypto', () => ({ decryptBotToken: () => 'x' }))
jest.mock('@/lib/agent/llm/conversation', () => ({
  loadConversation: jest.fn().mockResolvedValue([]),
  appendConversation: jest.fn(),
}))
jest.mock('@/lib/agent/llm/usage')
jest.mock('../queue', () => ({
  EXECUTOR_TIMEOUT_MS: { workdeck: 120_000 },
  TURN_TIMEOUT_NOTICE: 't',
  finishTurn: jest.fn(),
}))
jest.mock('../reply', () => ({ deliverReply: jest.fn() }))
jest.mock('../gate', () => ({ loadMessengerAgents: jest.fn(), requesterStillAllowed: jest.fn() }))
jest.mock('../context', () => ({
  downloadSlackImage: jest.fn(),
  formatTurnPrompt: (i: { text: string }) => i.text,
}))

const agent = {
  id: 'ag1',
  name: 'e',
  callWord: null,
  executor: 'workdeck' as const,
  persona: null,
  model: 'm',
  iconUrl: null,
  restrictMembers: false,
  allowedUserIds: [],
  scopes: ['ads:read' as const],
}
const turn = {
  id: 'T1',
  spaceId: 'S1',
  agentId: 'ag1',
  executor: 'workdeck',
  channelId: 'C1',
  threadTs: '1.0',
  workId: 'wk_1',
  requesterUserId: 'M1',
  requesterSlackUserId: 'U1',
  input: { text: '안녕', history: [], historySource: 'none', files: [], notes: [] },
  untrustedContext: false,
  credentialId: 'cred1',
  credential: 'tok',
  deadlineAt: new Date(Date.now() + 150_000),
} as unknown as StartedTurn

const responses = {
  end_turn: {
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: '끝' }],
    usage: { input_tokens: 11, output_tokens: 5 },
  },
  tool_use: {
    stop_reason: 'tool_use',
    content: [{ type: 'tool_use', id: 'tu1', name: 'x', input: {} }],
    usage: { input_tokens: 11, output_tokens: 5 },
  },
}

describe.each(['end_turn', 'tool_use'] as const)('사용량 기록 실패 — %s 응답', (kind) => {
  beforeEach(() => jest.clearAllMocks())
  it('재시도까지 실패하면 턴이 ok:false 이고 복구용 로그(turnId·응답 index·토큰)를 남긴다', async () => {
    const err = jest.spyOn(console, 'error').mockImplementation(() => {})
    ;(checkAndIncrementUsage as jest.Mock).mockResolvedValue({ allowed: true })
    ;(prisma.spaceMember.findUnique as jest.Mock).mockResolvedValue({ role: 'ADMIN' })
    ;(recordResponseUsage as jest.Mock).mockRejectedValue(new Error('db down'))
    mockCreate.mockResolvedValueOnce(responses[kind])
    const r = await runWorkdeckTurn(turn, agent, 'xoxb')
    expect(r.ok).toBe(false)
    expect(recordResponseUsage).toHaveBeenCalledTimes(2)
    expect(appendConversation).not.toHaveBeenCalled()
    const logged = err.mock.calls.flat().map(String).join(' ')
    expect(logged).toContain('T1')
    expect(logged).toMatch(/index=0/)
    expect(logged).toMatch(/inputTokens=11/)
    expect(logged).toMatch(/outputTokens=5/)
    err.mockRestore()
  })
})
