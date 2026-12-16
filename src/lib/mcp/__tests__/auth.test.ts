/** @jest-environment node */
const getClaims = jest.fn()
jest.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { getClaims } }) }))
jest.mock('@/lib/agent/identity/agent-token', () => ({
  AGENT_TOKEN_PREFIX: 'wdk_agt_',
  verifyAgentToken: jest.fn(),
}))
jest.mock('@/lib/worker-auth', () => ({
  WORKER_TOKEN_PREFIX: 'wdw_',
  authenticateWorker: jest.fn(),
}))
jest.mock('@/lib/prisma', () => ({
  prisma: {
    $queryRaw: jest.fn(),
    user: { findUnique: jest.fn() },
    spaceAgent: { findUnique: jest.fn(), findFirst: jest.fn() },
    spaceMember: { findUnique: jest.fn(), findMany: jest.fn() },
  },
}))

import { prisma } from '@/lib/prisma'
import { authenticateWorker } from '@/lib/worker-auth'
import { verifyAgentToken } from '@/lib/agent/identity/agent-token'
import { verifyToken } from '../auth'

const p = prisma as unknown as {
  $queryRaw: jest.Mock
  user: { findUnique: jest.Mock }
  spaceAgent: { findUnique: jest.Mock; findFirst: jest.Mock }
  spaceMember: { findUnique: jest.Mock; findMany: jest.Mock }
}
const URL_ = 'https://proj.supabase.co'
const req = (headers: Record<string, string> = {}) =>
  new Request('http://x/api/mcp/mcp', { headers })
const claims = (over: Record<string, unknown> = {}) => ({
  data: {
    claims: {
      sub: 'u1',
      aud: 'authenticated',
      iss: `${URL_}/auth/v1`,
      client_id: 'cid-1',
      session_id: 'sess-1',
      ...over,
    },
  },
  error: null,
})

describe('verifyToken', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    process.env.NEXT_PUBLIC_SUPABASE_URL = URL_
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
    delete process.env.MCP_ALLOWED_CLIENT_IDS
    p.user.findUnique.mockResolvedValue({ id: 'u1' })
    p.spaceAgent.findUnique.mockResolvedValue(null)
    p.$queryRaw.mockResolvedValue([{ ok: 1 }])
  })

  describe('OAuth 세션 생존 확인(연결 해제 즉시 차단)', () => {
    beforeEach(() => {
      p.spaceMember.findMany.mockResolvedValue([{ spaceId: 'sp1', role: 'MEMBER' }])
    })

    it('세션 행이 없으면(연결 해제됨) 401', async () => {
      getClaims.mockResolvedValue(claims())
      p.$queryRaw.mockResolvedValue([])
      expect(await verifyToken(req(), 'jwt')).toBeUndefined()
    })

    it('session_id 클레임이 없으면 DB 조회 없이 401', async () => {
      getClaims.mockResolvedValue(claims({ session_id: undefined }))
      expect(await verifyToken(req(), 'jwt')).toBeUndefined()
      expect(p.$queryRaw).not.toHaveBeenCalled()
    })

    it('client_id 없는 브라우저 세션 JWT는 세션 조회 전에 거부', async () => {
      getClaims.mockResolvedValue(claims({ client_id: undefined }))
      expect(await verifyToken(req(), 'jwt')).toBeUndefined()
      expect(p.$queryRaw).not.toHaveBeenCalled()
    })

    it('세션 조회 DB 오류는 401(토큰 원문 미노출)', async () => {
      getClaims.mockResolvedValue(claims())
      p.$queryRaw.mockRejectedValue(new Error('db down'))
      jest.spyOn(console, 'error').mockImplementation(() => {})
      expect(await verifyToken(req(), 'jwt')).toBeUndefined()
    })

    it('세션이 살아 있으면 기존대로 통과', async () => {
      getClaims.mockResolvedValue(claims())
      const info = await verifyToken(req(), 'jwt')
      expect(info).toBeDefined()
      expect(p.$queryRaw).toHaveBeenCalledTimes(1)
    })
  })

  it('에이전트 토큰 → principal을 extra에 담는다', async () => {
    ;(verifyAgentToken as jest.Mock).mockResolvedValue({
      spaceId: 'sp1',
      actor: { type: 'agent', id: 'ag1' },
      scopes: ['ads:read'],
    })
    const info = await verifyToken(req(), 'wdk_agt_tok.secret')
    expect(info?.extra).toEqual({
      spaceId: 'sp1',
      actor: { type: 'agent', id: 'ag1' },
      scopes: ['ads:read'],
    })
    expect(getClaims).not.toHaveBeenCalled()
  })

  it('폐기된 에이전트 토큰 → undefined(401)', async () => {
    ;(verifyAgentToken as jest.Mock).mockResolvedValue(null)
    await expect(verifyToken(req(), 'wdk_agt_tok.secret')).resolves.toBeUndefined()
  })

  it('verifyAgentToken이 던지면(모르는 저장 scope 등) undefined(401), 로그에 토큰이 없다', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    ;(verifyAgentToken as jest.Mock).mockRejectedValue(new Error('알 수 없는 scope: x'))
    await expect(verifyToken(req(), 'wdk_agt_tok.secretSECRET')).resolves.toBeUndefined()
    expect(spy).toHaveBeenCalled()
    expect(JSON.stringify(spy.mock.calls)).not.toContain('secretSECRET')
    spy.mockRestore()
  })

  it.each([
    ['client_id 없는 세션 JWT', { client_id: undefined }],
    ['audience가 다른 JWT', { aud: 'other' }],
    ['issuer가 다른 JWT', { iss: 'https://evil.supabase.co/auth/v1' }],
  ])('%s → undefined(401)', async (_l, over) => {
    getClaims.mockResolvedValue(claims(over))
    await expect(verifyToken(req(), 'jwt')).resolves.toBeUndefined()
  })

  it('Space 하나인 사용자 → user actor, 전체 scope', async () => {
    getClaims.mockResolvedValue(claims())
    p.spaceMember.findMany.mockResolvedValue([{ spaceId: 'sp1', role: 'ADMIN' }])
    const info = await verifyToken(req(), 'jwt')
    expect(info?.extra).toMatchObject({ spaceId: 'sp1', actor: { type: 'user', id: 'u1' } })
    expect((info?.extra as { scopes: string[] }).scopes).toContain('ads:write')
  })

  it('multi-space user without binding gets authError (최고참 멤버십으로 떨어지지 않음)', async () => {
    getClaims.mockResolvedValue(claims())
    p.spaceMember.findMany.mockResolvedValue([
      { spaceId: 'sp1', role: 'ADMIN' },
      { spaceId: 'sp2', role: 'MEMBER' },
    ])
    const info = await verifyToken(req(), 'jwt')
    expect(info?.extra).toEqual({ authError: expect.stringContaining('client_id=cid-1') })
  })

  it('헤더로 고른 Space가 구성원 Space면 그 Space', async () => {
    getClaims.mockResolvedValue(claims())
    p.spaceMember.findMany.mockResolvedValue([
      { spaceId: 'sp1', role: 'ADMIN' },
      { spaceId: 'sp2', role: 'MEMBER' },
    ])
    const info = await verifyToken(req({ 'x-workdeck-space-id': 'sp2' }), 'jwt')
    expect(info?.extra).toMatchObject({ spaceId: 'sp2' })
  })

  it('헤더로 고른 Space가 구성원 Space가 아니면 authError', async () => {
    getClaims.mockResolvedValue(claims())
    p.spaceMember.findMany.mockResolvedValue([{ spaceId: 'sp1', role: 'ADMIN' }])
    const info = await verifyToken(req({ 'x-workdeck-space-id': 'sp9' }), 'jwt')
    expect(info?.extra).toHaveProperty('authError')
  })

  it('연동 계정에 묶인 client_id → integration actor, 그 Space 고정', async () => {
    getClaims.mockResolvedValue(claims())
    p.spaceAgent.findUnique.mockResolvedValue({
      id: 'int1',
      spaceId: 'sp2',
      kind: 'integration',
      scopes: ['meta:read'],
      status: 'ACTIVE',
    })
    p.spaceMember.findUnique.mockResolvedValue({ role: 'ADMIN' })
    const info = await verifyToken(req(), 'jwt')
    expect(info?.extra).toEqual({
      spaceId: 'sp2',
      actor: { type: 'integration', id: 'int1' },
      scopes: ['meta:read'],
      requesterUserId: 'u1',
    })
  })

  it('연동 계정 Space의 구성원이 아니면 바인딩을 무시하고 본인 Space(user actor) — 선점 DoS 방지', async () => {
    getClaims.mockResolvedValue(claims())
    p.spaceAgent.findUnique.mockResolvedValue({
      id: 'int1',
      spaceId: 'sp2',
      kind: 'integration',
      scopes: [],
      status: 'ACTIVE',
    })
    p.spaceMember.findUnique.mockResolvedValue(null)
    p.spaceMember.findMany.mockResolvedValue([{ spaceId: 'sp1', role: 'ADMIN' }])
    const info = await verifyToken(req({ 'x-workdeck-space-id': 'sp1' }), 'jwt')
    expect(p.spaceMember.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { spaceId_userId: { spaceId: 'sp2', userId: 'u1' } } })
    )
    // 바인딩된 Space(sp2)는 주지 않는다 — 본인 멤버십(sp1)의 user actor
    expect(info?.extra).toMatchObject({ spaceId: 'sp1', actor: { type: 'user', id: 'u1' } })
  })

  describe('역할 상한(플래그 무관)', () => {
    const scopesOf = (info: { extra?: unknown } | undefined) =>
      (info?.extra as { scopes: string[] }).scopes
    const boundMeta = {
      id: 'int1',
      spaceId: 'sp2',
      kind: 'integration',
      scopes: ['meta:write', 'secret:read'],
      status: 'ACTIVE',
    }

    it.each([undefined, '0'])(
      '연결 안 된 MEMBER → secret:* 없음, ADMIN → 전부 (AGENT_ROLE_CEILING=%s)',
      async (flag) => {
        if (flag === undefined) delete process.env.AGENT_ROLE_CEILING
        else process.env.AGENT_ROLE_CEILING = flag
        getClaims.mockResolvedValue(claims())
        p.spaceMember.findMany.mockResolvedValue([{ spaceId: 'sp1', role: 'MEMBER' }])
        const member = scopesOf(await verifyToken(req(), 'jwt'))
        expect(member).toContain('ads:write')
        expect(member.some((s) => s.startsWith('secret:'))).toBe(false)
        p.spaceMember.findMany.mockResolvedValue([{ spaceId: 'sp1', role: 'ADMIN' }])
        expect(scopesOf(await verifyToken(req(), 'jwt'))).toContain('secret:read')
        delete process.env.AGENT_ROLE_CEILING
      }
    )

    it('Space 2개 + 헤더 → 헤더로 고른 Space 의 역할 상한', async () => {
      getClaims.mockResolvedValue(claims())
      p.spaceMember.findMany.mockResolvedValue([
        { spaceId: 'sp1', role: 'ADMIN' },
        { spaceId: 'sp2', role: 'MEMBER' },
      ])
      const sp1 = scopesOf(await verifyToken(req({ 'x-workdeck-space-id': 'sp1' }), 'jwt'))
      const sp2 = scopesOf(await verifyToken(req({ 'x-workdeck-space-id': 'sp2' }), 'jwt'))
      expect(sp1).toContain('secret:write')
      expect(sp2).not.toContain('secret:write')
    })

    it('연결된 integration + MEMBER → 저장 scope ∩ MEMBER 상한', async () => {
      getClaims.mockResolvedValue(claims())
      p.spaceAgent.findUnique.mockResolvedValue(boundMeta)
      p.spaceMember.findUnique.mockResolvedValue({ role: 'MEMBER' })
      expect(scopesOf(await verifyToken(req(), 'jwt'))).toEqual(['meta:write'])
      p.spaceMember.findUnique.mockResolvedValue({ role: 'ADMIN' })
      expect(scopesOf(await verifyToken(req(), 'jwt'))).toEqual(['meta:write', 'secret:read'])
    })

    it('역할 ADMIN→MEMBER 변경 후 같은 토큰 재요청 → 좁아진다', async () => {
      getClaims.mockResolvedValue(claims())
      p.spaceMember.findMany.mockResolvedValue([{ spaceId: 'sp1', role: 'ADMIN' }])
      expect(scopesOf(await verifyToken(req(), 'jwt'))).toContain('secret:env')
      p.spaceMember.findMany.mockResolvedValue([{ spaceId: 'sp1', role: 'MEMBER' }])
      expect(scopesOf(await verifyToken(req(), 'jwt'))).not.toContain('secret:env')
    })
  })

  it('허용 목록이 있으면 목록 밖 미바인딩 client_id → undefined', async () => {
    process.env.MCP_ALLOWED_CLIENT_IDS = 'cid-ok'
    getClaims.mockResolvedValue(claims())
    await expect(verifyToken(req(), 'jwt')).resolves.toBeUndefined()
  })

  it('NEXT_PUBLIC_SUPABASE_URL 끝 슬래시는 iss 비교에서 정규화된다', async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = `${URL_}/`
    getClaims.mockResolvedValue(claims())
    p.spaceMember.findMany.mockResolvedValue([{ spaceId: 'sp1', role: 'ADMIN' }])
    const info = await verifyToken(req(), 'jwt')
    expect(info?.extra).toMatchObject({ spaceId: 'sp1' })
  })

  it('iss에 끝 슬래시가 붙은 JWT는 거부(정확 일치)', async () => {
    getClaims.mockResolvedValue(claims({ iss: `${URL_}/auth/v1/` }))
    await expect(verifyToken(req(), 'jwt')).resolves.toBeUndefined()
  })

  it('aud가 배열이고 authenticated를 포함하면 허용', async () => {
    getClaims.mockResolvedValue(claims({ aud: ['x', 'authenticated'] }))
    p.spaceMember.findMany.mockResolvedValue([{ spaceId: 'sp1', role: 'ADMIN' }])
    const info = await verifyToken(req(), 'jwt')
    expect(info?.extra).toMatchObject({ spaceId: 'sp1' })
  })

  it('aud 배열에 authenticated가 없으면 거부', async () => {
    getClaims.mockResolvedValue(claims({ aud: ['x'] }))
    await expect(verifyToken(req(), 'jwt')).resolves.toBeUndefined()
  })

  it('사용자를 찾을 수 없으면 undefined(401)', async () => {
    getClaims.mockResolvedValue(claims())
    p.user.findUnique.mockResolvedValue(null)
    await expect(verifyToken(req(), 'jwt')).resolves.toBeUndefined()
  })

  it('소속 Space가 0개면 authError', async () => {
    getClaims.mockResolvedValue(claims())
    p.spaceMember.findMany.mockResolvedValue([])
    const info = await verifyToken(req(), 'jwt')
    expect(info?.extra).toEqual({ authError: expect.any(String) })
  })

  it.each([
    ['integration이 아닌 신원', { kind: 'agent', status: 'ACTIVE' }],
    ['비활성 연동 계정', { kind: 'integration', status: 'DISABLED' }],
  ])(
    '그 Space 구성원인데 바인딩된 client_id가 %s이면 authError (멤버십 경로로 폴백하지 않음)',
    async (_l, over) => {
      getClaims.mockResolvedValue(claims())
      p.spaceAgent.findUnique.mockResolvedValue({ id: 'int1', spaceId: 'sp2', scopes: [], ...over })
      p.spaceMember.findUnique.mockResolvedValue({ role: 'ADMIN' })
      const info = await verifyToken(req(), 'jwt')
      expect(info?.extra).toEqual({ authError: expect.any(String) })
      expect(p.spaceMember.findMany).not.toHaveBeenCalled()
    }
  )

  it('허용 목록 안의 미바인딩 client_id → 허용', async () => {
    process.env.MCP_ALLOWED_CLIENT_IDS = 'a, cid-1'
    getClaims.mockResolvedValue(claims())
    p.spaceMember.findMany.mockResolvedValue([{ spaceId: 'sp1', role: 'ADMIN' }])
    const info = await verifyToken(req(), 'jwt')
    expect(info?.extra).toMatchObject({ spaceId: 'sp1' })
  })

  it('바인딩된 client_id는 허용 목록과 무관하게 바인딩 경로(그 Space 구성원)', async () => {
    process.env.MCP_ALLOWED_CLIENT_IDS = 'cid-ok'
    getClaims.mockResolvedValue(claims())
    p.spaceAgent.findUnique.mockResolvedValue({
      id: 'int1',
      spaceId: 'sp2',
      kind: 'integration',
      scopes: [],
      status: 'ACTIVE',
    })
    p.spaceMember.findUnique.mockResolvedValue({ role: 'MEMBER' })
    const info = await verifyToken(req(), 'jwt')
    expect(info?.extra).toMatchObject({
      spaceId: 'sp2',
      actor: { type: 'integration', id: 'int1' },
    })
  })

  it('바인딩 Space 비구성원 + 허용 목록 밖 client_id → 일반 규칙대로 401', async () => {
    process.env.MCP_ALLOWED_CLIENT_IDS = 'cid-ok'
    getClaims.mockResolvedValue(claims())
    p.spaceAgent.findUnique.mockResolvedValue({
      id: 'int1',
      spaceId: 'sp2',
      kind: 'integration',
      scopes: [],
      status: 'ACTIVE',
    })
    p.spaceMember.findUnique.mockResolvedValue(null)
    await expect(verifyToken(req(), 'jwt')).resolves.toBeUndefined()
  })
})

describe('verifyToken: 목록 전용 worker 토큰(wdw_)', () => {
  const auth = authenticateWorker as jest.Mock
  const scope = (agentId: string | null) => ({
    scope: { kind: 'space', tokenId: 'wt1', spaceId: 'sp1', workspaceId: null, agentId },
  })
  beforeEach(() => {
    jest.resetAllMocks()
  })

  it('에이전트에 묶인 토큰 + ACTIVE hermes 에이전트 → 목록 전용(scopes [], authError)', async () => {
    auth.mockResolvedValue(scope('ag1'))
    p.spaceAgent.findFirst.mockResolvedValue({ id: 'ag1' })
    const r = await verifyToken(req(), 'wdw_abc')
    expect(r).toMatchObject({
      token: 'wdw_abc',
      scopes: [],
      clientId: 'ag1',
      extra: { authError: expect.stringContaining('진행 중인 작업이 없어') },
    })
    // MCP 핑마다 lastUsedAt 을 쓰지 않는다.
    const [headers, opts] = auth.mock.calls[0]
    expect((headers as Headers).get('x-worker-api-key')).toBe('wdw_abc')
    expect(opts).toEqual({ allowAgentBound: true, touchLastUsed: false })
    expect(p.spaceAgent.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'ag1',
          spaceId: 'sp1',
          status: 'ACTIVE',
          kind: 'agent',
          executor: 'hermes',
        }),
      })
    )
  })
  it('에이전트에 묶이지 않은 wdw_ → 401', async () => {
    auth.mockResolvedValue(scope(null))
    expect(await verifyToken(req(), 'wdw_abc')).toBeUndefined()
    expect(p.spaceAgent.findFirst).not.toHaveBeenCalled()
  })
  it('폐기·만료·미존재(authenticateWorker 오류) → 401', async () => {
    auth.mockResolvedValue({ error: { status: 401 } })
    expect(await verifyToken(req(), 'wdw_abc')).toBeUndefined()
  })
  it('에이전트 DISABLED·executor≠hermes(조회 결과 없음) → 401', async () => {
    auth.mockResolvedValue(scope('ag1'))
    p.spaceAgent.findFirst.mockResolvedValue(null)
    expect(await verifyToken(req(), 'wdw_abc')).toBeUndefined()
  })
  it('예외 → 401', async () => {
    auth.mockRejectedValue(new Error('db'))
    expect(await verifyToken(req(), 'wdw_abc')).toBeUndefined()
  })
})
