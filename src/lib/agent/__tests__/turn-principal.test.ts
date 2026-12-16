/** @jest-environment node */
jest.mock('@/lib/prisma', () => ({ prisma: { $queryRaw: jest.fn() } }))
jest.mock('@/lib/agent/audit', () => ({
  AUDIT_UNAVAILABLE: 'x',
  startToolAudit: jest.fn().mockResolvedValue('aud1'),
  finishToolAudit: jest.fn(),
  maskSecrets: (s: string) => s,
}))
jest.mock('@/lib/billing/entitlement', () => ({
  deckForScope: jest.requireActual('@/lib/billing/entitlement').deckForScope,
  deckUnavailableReason: jest.fn().mockResolvedValue(null),
}))
import { prisma } from '@/lib/prisma'
import { finishToolAudit, startToolAudit } from '@/lib/agent/audit'
import { canPostSlack } from '@/lib/agent/identity/principal'
import { turnPrincipalOf } from '@/lib/agent/identity/turn-credential'
import { buildToolContext, readAuthExtra, runTool } from '@/lib/agent/tools/run-tool'
import type { ToolDefinition } from '@/lib/agent/tools/types'

const turn = {
  id: 't1',
  workId: 'wk_turn',
  requesterUserId: 'u1',
  requesterSlackUserId: 'U123',
  untrustedContext: false,
}
const liveRow = {
  status: 'RUNNING',
  deadlineAt: new Date(Date.now() + 60_000),
  untrustedContext: false,
  agentStatus: 'ACTIVE',
  agentKind: 'agent',
  agentScopes: ['sellerhub:write'],
  role: 'ADMIN',
}
const agent = { id: 'ag1', spaceId: 'sp1', scopes: ['sellerhub:write' as const] }

describe('작업 principal', () => {
  beforeEach(() => {
    ;(startToolAudit as jest.Mock).mockResolvedValue('aud1')
    ;(finishToolAudit as jest.Mock).mockResolvedValue(undefined)
    // 도구 호출마다 하는 턴 재검증 — 기본은 정상(RUNNING·ACTIVE·구성원).
    ;(prisma.$queryRaw as jest.Mock).mockResolvedValue([liveRow])
  })

  it('buildToolContext(turn): meta.workId·authenticatedUserId 무시', () => {
    const principal = turnPrincipalOf(turn, agent, 'cred1')
    const ctx = buildToolContext(principal, { workId: 'wk_attacker' })
    expect(ctx).toMatchObject({
      workId: 'wk_turn',
      requesterUserId: 'u1',
      requesterSlackUserId: 'U123',
      untrustedContext: false,
      actorTokenId: 'turn:cred1',
    })
    expect(ctx.authenticatedUserId).toBeUndefined()
  })

  it('untrusted: actorTokenId 없음, untrustedContext true', () => {
    const ctx = buildToolContext(
      turnPrincipalOf({ ...turn, untrustedContext: true }, agent, 'cred1'),
      {}
    )
    expect(ctx.untrustedContext).toBe(true)
    expect(ctx.actorTokenId).toBeUndefined()
  })

  it('readAuthExtra: turn 5필드를 복사, 하나라도 틀리면 거부', () => {
    const principal = turnPrincipalOf(turn, agent, 'cred1')
    const ok = readAuthExtra({ ...principal })
    expect(ok.ok && ok.principal.turn).toEqual(principal.turn)
    for (const k of Object.keys(principal.turn!)) {
      const bad = { ...principal, turn: { ...principal.turn, [k]: 1 } }
      expect(readAuthExtra(bad).ok).toBe(false)
    }
    expect(readAuthExtra({ ...principal, turn: null }).ok).toBe(false)
  })

  it('runTool: untrusted ctx 에서 directWrite 도구 → ToolUserError, execute 미호출', async () => {
    const execute = jest.fn()
    const def: ToolDefinition = {
      name: 'x_write',
      description: '',
      inputSchema: {},
      mode: 'write',
      directWrite: true,
      scope: null,
      execute,
    }
    const base = buildToolContext(
      turnPrincipalOf({ ...turn, untrustedContext: true }, agent, 'c'),
      {}
    )
    await expect(runTool(def, base, {})).rejects.toThrow('신뢰할 수 없는 대화 맥락')
    expect(execute).not.toHaveBeenCalled()
    // 신뢰된 작업은 통과
    execute.mockResolvedValue({ ok: 1 })
    await expect(runTool(def, { ...base, untrustedContext: false }, {})).resolves.toEqual({ ok: 1 })
  })

  it('canPostSlack: untrustedContext → false', () => {
    const c = { actor: { type: 'agent' as const, id: 'a' }, scopes: ['sellerhub:write'] }
    expect(canPostSlack(c)).toBe(true)
    expect(canPostSlack({ ...c, untrustedContext: true })).toBe(false)
  })

  it('runTool: 도구 호출마다 재검증 — 턴이 끝났으면 거부(감사 denied), execute 미호출', async () => {
    const execute = jest.fn().mockResolvedValue({ ok: 1 })
    const def: ToolDefinition = {
      name: 'x_read',
      description: '',
      inputSchema: {},
      mode: 'read',
      scope: 'sellerhub:write',
      execute,
    }
    const ctx = buildToolContext(turnPrincipalOf(turn, agent, 'c'), {})
    expect(ctx.turnId).toBe('t1')
    await expect(runTool(def, ctx, {})).resolves.toEqual({ ok: 1 })
    ;(prisma.$queryRaw as jest.Mock).mockResolvedValue([{ ...liveRow, status: 'FAILED' }])
    execute.mockClear()
    await expect(runTool(def, ctx, {})).rejects.toThrow('작업이 끝났거나 권한이 바뀌어')
    expect(execute).not.toHaveBeenCalled()
    expect(startToolAudit).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: 'denied' }))
  })

  it('runTool: 재검증 쿼리가 실패하면 거부한다(fail closed)', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    ;(prisma.$queryRaw as jest.Mock).mockRejectedValue(new Error('db down'))
    const execute = jest.fn()
    const def: ToolDefinition = {
      name: 'x_read',
      description: '',
      inputSchema: {},
      mode: 'read',
      scope: 'sellerhub:write',
      execute,
    }
    const ctx = buildToolContext(turnPrincipalOf(turn, agent, 'c'), {})
    await expect(runTool(def, ctx, {})).rejects.toThrow('작업이 끝났거나')
    expect(execute).not.toHaveBeenCalled()
    spy.mockRestore()
  })

  it('runTool: 재검증으로 바뀐 scope 가 ctx 에 반영된다(에이전트 scope 회수 → 거부)', async () => {
    const execute = jest.fn()
    const def: ToolDefinition = {
      name: 'x_read',
      description: '',
      inputSchema: {},
      mode: 'read',
      scope: 'sellerhub:write',
      execute,
    }
    const ctx = buildToolContext(turnPrincipalOf(turn, agent, 'c'), {})
    ;(prisma.$queryRaw as jest.Mock).mockResolvedValue([{ ...liveRow, agentScopes: [] }])
    await expect(runTool(def, ctx, {})).rejects.toThrow('권한(scope)이 없습니다')
    expect(execute).not.toHaveBeenCalled()
  })
})
