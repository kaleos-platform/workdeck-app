/** @jest-environment node */
// MCP 라우트: 작업 자격(turn)이면 모델이 넘긴 requesterSlackUserId 로 요청자를 바꾸지 않는다.
type Handler = (args: unknown, extra: unknown) => Promise<unknown>
jest.mock('mcp-handler', () => ({
  createMcpHandler: (init: (s: unknown) => void) => {
    init({
      registerTool: (name: string, _cfg: unknown, h: Handler) => {
        const g = globalThis as { __mcpHandlers?: Record<string, Handler> }
        ;(g.__mcpHandlers ??= {})[name] = h
      },
    })
    return jest.fn()
  },
  withMcpAuth: (h: unknown) => h,
}))
jest.mock('@/lib/mcp/auth', () => ({ verifyToken: jest.fn() }))
jest.mock('@/lib/prisma', () => ({ prisma: {} }))
const resolveRequester = jest.fn()
jest.mock('@/lib/agent/requester', () => ({
  ...jest.requireActual('@/lib/agent/requester'),
  resolveRequester: (...a: unknown[]) => resolveRequester(...a),
}))
const runToolMock = jest.fn()
jest.mock('@/lib/agent/tools/run-tool', () => ({
  ...jest.requireActual('@/lib/agent/tools/run-tool'),
  runTool: (...a: unknown[]) => runToolMock(...a),
}))
import '../../../../app/api/mcp/[transport]/route'
import { turnPrincipalOf } from '@/lib/agent/identity/turn-credential'

const principal = turnPrincipalOf(
  {
    id: 't1',
    workId: 'wk_turn',
    requesterUserId: 'u1',
    requesterSlackUserId: 'U123',
    untrustedContext: false,
  },
  { id: 'ag1', spaceId: 'sp1', scopes: ['sellerhub:read'] },
  'cred1'
)

const handlers = (globalThis as unknown as { __mcpHandlers: Record<string, Handler> }).__mcpHandlers

describe('MCP 라우트: turn 자격', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    runToolMock.mockResolvedValue({ ok: true })
    resolveRequester.mockResolvedValue({ requesterUserId: 'u-attacker' })
  })

  it('turn 자격 + requesterSlackUserId=U999 → ctx 요청자 u1, resolveRequester 미호출', async () => {
    await handlers['whoami'](
      { requesterSlackUserId: 'U999', workId: 'wk_attacker' },
      {
        authInfo: { extra: { ...principal } },
      }
    )
    expect(resolveRequester).not.toHaveBeenCalled()
    expect(runToolMock.mock.calls[0][1]).toMatchObject({
      requesterUserId: 'u1',
      requesterSlackUserId: 'U123',
      workId: 'wk_turn',
    })
  })

  it('turn 이 없으면 기존대로 withRequester 가 요청자를 해석한다', async () => {
    const { turn: _t, ...plain } = principal
    await handlers['whoami']({ requesterSlackUserId: 'U999' }, { authInfo: { extra: plain } })
    expect(resolveRequester).toHaveBeenCalledWith('sp1', 'U999')
  })
})
