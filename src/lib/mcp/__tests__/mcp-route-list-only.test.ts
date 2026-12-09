/** @jest-environment node */
// 실제 mcp-handler 라우트로 목록 전용 주체(wdw_)와 작업 자격(wdk_turn_)의 차이를 확인한다.
// DB·자격 검증 계층만 mock 한다.
jest.mock('@/lib/prisma', () => ({ prisma: { spaceAgent: { findFirst: jest.fn() } } }))
jest.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: {} }) }))
jest.mock('@/lib/worker-auth', () => ({
  WORKER_TOKEN_PREFIX: 'wdw_',
  authenticateWorker: jest.fn(),
}))
jest.mock('@/lib/agent/identity/turn-credential', () => ({
  ...jest.requireActual('@/lib/agent/identity/turn-credential'),
  verifyTurnCredential: jest.fn(),
}))
const runToolMock = jest.fn()
jest.mock('@/lib/agent/tools/run-tool', () => ({
  ...jest.requireActual('@/lib/agent/tools/run-tool'),
  runTool: (...a: unknown[]) => runToolMock(...a),
}))

import { prisma } from '@/lib/prisma'
import { authenticateWorker } from '@/lib/worker-auth'
import { turnPrincipalOf, verifyTurnCredential } from '@/lib/agent/identity/turn-credential'

// mcp-handler 가 만드는 타이머가 jest 종료를 막는다 — 이 파일 안에서만 unref 한다.
const realSetTimeout = global.setTimeout
const realSetInterval = global.setInterval
global.setTimeout = ((...a: Parameters<typeof setTimeout>) => {
  const t = realSetTimeout(...a)
  t.unref?.()
  return t
}) as typeof setTimeout
global.setInterval = ((...a: Parameters<typeof setInterval>) => {
  const t = realSetInterval(...a)
  t.unref?.()
  return t
}) as typeof setInterval
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { POST } = require('../../../../app/api/mcp/[transport]/route') as {
  POST: (r: Request) => Promise<Response>
}
afterAll(() => {
  global.setTimeout = realSetTimeout
  global.setInterval = realSetInterval
})

const rpc = async (bearer: string, body: unknown) => {
  const res = await POST(
    new Request('http://x/api/mcp/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${bearer}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(body),
    })
  )
  const text = await res.text()
  // 응답이 SSE(`data: {...}`)일 수도, JSON 일 수도 있다.
  const line = text.split('\n').find((l) => l.startsWith('data:'))
  return {
    status: res.status,
    json: line ? JSON.parse(line.slice(5)) : text ? JSON.parse(text) : null,
  }
}

const init = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'hermes', version: '1' },
  },
}
const list = { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }
const call = {
  jsonrpc: '2.0',
  id: 3,
  method: 'tools/call',
  params: { name: 'whoami', arguments: {} },
}

describe('MCP 라우트(실제 핸들러): 목록 전용 vs 작업 자격', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    runToolMock.mockResolvedValue({ ok: true })
  })

  it('목록 전용(wdw_): initialize·tools/list 성공, tools/call 은 거절 문구 isError 이고 도구는 실행되지 않는다', async () => {
    ;(authenticateWorker as jest.Mock).mockResolvedValue({
      scope: { kind: 'space', tokenId: 'wt1', spaceId: 'sp1', workspaceId: null, agentId: 'ag1' },
    })
    ;(prisma.spaceAgent.findFirst as jest.Mock).mockResolvedValue({ id: 'ag1' })

    const i = await rpc('wdw_conn', init)
    expect(i.status).toBe(200)
    expect(i.json.result.serverInfo.name).toBe('workdeck')

    const l = await rpc('wdw_conn', list)
    expect(l.status).toBe(200)
    expect(l.json.result.tools.map((t: { name: string }) => t.name)).toContain('whoami')

    const c = await rpc('wdw_conn', call)
    expect(c.status).toBe(200)
    expect(c.json.result.isError).toBe(true)
    expect(c.json.result.content[0].text).toContain('진행 중인 작업이 없어')
    // runTool(감사 행 기록 포함)에 도달하지 않았다.
    expect(runToolMock).not.toHaveBeenCalled()
  })

  it('작업 자격(wdk_turn_): 같은 흐름에서 tools/call 이 도구를 실행한다', async () => {
    ;(verifyTurnCredential as jest.Mock).mockResolvedValue(
      turnPrincipalOf(
        {
          id: 't1',
          workId: 'wk1',
          requesterUserId: 'u1',
          requesterSlackUserId: 'U1',
          untrustedContext: false,
        },
        { id: 'ag1', spaceId: 'sp1', scopes: ['sellerhub:read'] },
        'cred1'
      )
    )
    expect((await rpc('wdk_turn_x', init)).status).toBe(200)
    expect((await rpc('wdk_turn_x', list)).status).toBe(200)
    const c = await rpc('wdk_turn_x', call)
    expect(c.json.result.isError).toBeFalsy()
    expect(runToolMock).toHaveBeenCalledTimes(1)
  })

  it('wdw_ 가 에이전트에 묶이지 않았으면 401', async () => {
    ;(authenticateWorker as jest.Mock).mockResolvedValue({
      scope: { kind: 'space', tokenId: 'wt1', spaceId: 'sp1', workspaceId: null, agentId: null },
    })
    expect((await rpc('wdw_space', init)).status).toBe(401)
  })
})
