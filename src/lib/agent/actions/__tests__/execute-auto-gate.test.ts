/** @jest-environment node */
// approveAndExecute autoGate — 게이트 트랜잭션 안에서 scope·부여자·토큰·결정자 소속/역할을 다시 확인한다. 안 맞으면 전이하지 않는다.
import { prisma } from '@/lib/prisma'
import { approveAndExecute } from '../execute'
import { deciderDenial, requiredDecisionRole } from '../decision-policy'
import { finishToolAudit, startToolAudit } from '@/lib/agent/audit'
import { deckUnavailableReason } from '@/lib/billing/entitlement'

jest.mock('@/lib/agent/policy/check', () => ({
  checkPolicy: jest.fn(async () => ({ verdict: 'pass' })),
}))
jest.mock('@/lib/prisma', () => ({
  prisma: {
    agentPendingAction: { findUnique: jest.fn(), updateMany: jest.fn(), update: jest.fn() },
    agentTurnCredential: { findUnique: jest.fn() },
    spaceAgent: { findFirst: jest.fn() },
    $transaction: jest.fn(),
  },
}))
jest.mock('@/lib/billing/entitlement', () => ({
  deckUnavailableReason: jest.fn().mockResolvedValue(null),
}))
jest.mock('@/lib/agent/audit', () => ({
  startToolAudit: jest.fn().mockResolvedValue('aud1'),
  finishToolAudit: jest.fn(),
  maskSecrets: (s: string) => s,
}))
const isExternalAction = jest.fn().mockReturnValue(false)
jest.mock('../decision-policy', () => ({
  ...jest.requireActual('../decision-policy'),
  deciderDenial: jest.fn().mockResolvedValue(null),
  needsWebReview: () => false,
  isExternalAction: (...a: unknown[]) => isExternalAction(...a),
  requiredDecisionRole: jest.fn().mockResolvedValue('ADMIN'),
  WEB_REVIEW_REQUIRED: 'x',
}))
const execute = jest.fn().mockResolvedValue({ planId: 'pl1' })
const executeInTx = jest.fn().mockResolvedValue({ planId: 'pl-tx' })
// 기본 정의는 executeInTx 가 없다(작업 자격 바로 실행 대상이 아님). 테스트가 mockDefs.current 로 바꾼다.
const mockDefs = { current: null as null | Record<string, unknown> }
jest.mock('../registry', () => ({
  getActionDefinition: () =>
    mockDefs.current ?? { paramsSchema: { parse: (v: unknown) => v }, execute },
}))

const p = prisma as unknown as {
  agentPendingAction: { findUnique: jest.Mock; updateMany: jest.Mock; update: jest.Mock }
  agentTurnCredential: { findUnique: jest.Mock }
  spaceAgent: { findFirst: jest.Mock }
  $transaction: jest.Mock
}
const tx = {
  $queryRaw: jest.fn(),
  agentPendingAction: {
    updateMany: jest.fn(),
    findUniqueOrThrow: jest.fn(),
    update: jest.fn(),
    count: jest.fn(),
  },
  spaceAgent: { findFirst: jest.fn() },
}
const agentGate = {
  autoGate: {
    kind: 'agent' as const,
    agentId: 'ag1',
    tokenId: 'tok1',
    requiredScope: 'sellerhub:write',
  },
}
const integrationGate = {
  autoGate: { kind: 'integration' as const, agentId: 'ag1', requiredScope: 'sellerhub:write' },
}
const okAgent = {
  status: 'ACTIVE',
  scopes: ['sellerhub:write'],
  writeGrants: { 'sellerhub:write': { userId: 'admin1', at: '2026-11-20T00:00:00Z' } },
}
const okToken = { revokedAt: null, expiresAt: null }
const okMember = { role: 'ADMIN' }
// 신뢰 계정(user·integration)은 잠근 구성원 행의 grant 가 필요하다.
const grant = { 'sellerhub:write': { grantedBy: 'owner1', grantedAt: '2026-12-15T00:00:00Z' } }
const trustedMember = { role: 'ADMIN', autoExecGrants: grant }
const memberGranted = { role: 'MEMBER', autoExecGrants: grant }

// 쿼리 순서: 에이전트 행 → (agent 만) 토큰 행 → SpaceMember 행
function setup(agent: unknown, token: unknown, member: unknown = okMember, kind = 'agent') {
  tx.$queryRaw.mockResolvedValueOnce(agent ? [agent] : [])
  if (kind === 'agent') tx.$queryRaw.mockResolvedValueOnce(token ? [token] : [])
  tx.$queryRaw.mockResolvedValueOnce(member ? [member] : [])
}

beforeEach(() => {
  jest.clearAllMocks()
  isExternalAction.mockReturnValue(false)
  p.agentPendingAction.findUnique.mockReset()
  tx.$queryRaw.mockReset()
  p.$transaction.mockImplementation((fn: (t: typeof tx) => unknown) => fn(tx))
  tx.agentPendingAction.updateMany.mockResolvedValue({ count: 1 })
  tx.agentPendingAction.count.mockReset().mockResolvedValue(0)
  p.agentPendingAction.findUnique
    .mockResolvedValueOnce({
      status: 'PENDING',
      spaceId: 'sp1',
      deckKey: 'd',
      actionType: 't',
      payload: {},
    })
    .mockResolvedValueOnce({
      actionType: 't',
      spaceId: 'sp1',
      actorType: 'agent',
      actorId: 'ag1',
      actorTokenId: 'tok1',
      requesterUserId: null,
      workId: 'w',
      payload: {},
    })
  p.agentPendingAction.update.mockResolvedValue({})
  mockDefs.current = null
  delete process.env.AGENT_ROLE_CEILING
  p.spaceAgent.findFirst.mockResolvedValue({ name: '에밀리' })
})

test('조건이 맞으면 트랜잭션 안에서 전이하고 실행한다', async () => {
  setup(okAgent, okToken)
  const r = await approveAndExecute('a1', 'admin1', agentGate)
  expect(r).toMatchObject({ ok: true, status: 'EXECUTED' })
  expect(tx.agentPendingAction.updateMany).toHaveBeenCalled()
  expect(p.agentPendingAction.updateMany).not.toHaveBeenCalled()
  // 에이전트·토큰·결정자 SpaceMember 행을 모두 FOR UPDATE 로 잠근다
  expect(tx.$queryRaw.mock.calls).toHaveLength(3)
  for (const c of tx.$queryRaw.mock.calls) expect(String(c[0])).toContain('FOR UPDATE')
  expect(String(tx.$queryRaw.mock.calls[2][0])).toContain('SpaceMember')
  // 자동 실행 표시 — 전이에 autoExecuted, 실행 ctx 에 autoExecuted·actorName
  expect(tx.agentPendingAction.updateMany.mock.calls[0][0].data).toMatchObject({
    status: 'APPROVED',
    autoExecuted: true,
  })
  expect(execute.mock.calls[0][0]).toMatchObject({ autoExecuted: true, actorName: '에밀리' })
})

test.each([
  ['쓰기 scope 회수', { ...okAgent, scopes: ['sellerhub:read'] }, okToken, okMember],
  [
    '부여자가 다름',
    { ...okAgent, writeGrants: { 'sellerhub:write': { userId: 'other' } } },
    okToken,
    okMember,
  ],
  ['부여자 기록 없음', { ...okAgent, writeGrants: {} }, okToken, okMember],
  ['에이전트 비활성', { ...okAgent, status: 'DISABLED' }, okToken, okMember],
  ['토큰 폐기', okAgent, { revokedAt: new Date(), expiresAt: null }, okMember],
  ['토큰 만료', okAgent, { revokedAt: null, expiresAt: new Date(Date.now() - 1000) }, okMember],
  ['토큰 없음', okAgent, null, okMember],
  ['결정자 구성원 제거', okAgent, okToken, null],
  ['결정자 ADMIN → MEMBER 강등', okAgent, okToken, { role: 'MEMBER' }],
])('agent %s → BLOCKED, 전이·실행 없음', async (_n, agent, token, member) => {
  setup(agent, token, member)
  const r = await approveAndExecute('a1', 'admin1', agentGate)
  expect(r).toMatchObject({ ok: false, status: 'BLOCKED' })
  expect(tx.agentPendingAction.updateMany).not.toHaveBeenCalled()
  expect(execute).not.toHaveBeenCalled()
})

test('integration: 토큰·부여자 대조 없이 에이전트 ACTIVE·scope·결정자 역할만 본다', async () => {
  setup({ ...okAgent, writeGrants: {} }, null, trustedMember, 'integration')
  const r = await approveAndExecute('a1', 'member1', integrationGate)
  expect(r).toMatchObject({ ok: true, status: 'EXECUTED' })
  expect(tx.$queryRaw).toHaveBeenCalledTimes(2)
})

test.each([
  ['scope 회수', { ...okAgent, scopes: [] }, okMember],
  ['에이전트 비활성', { ...okAgent, status: 'DISABLED' }, okMember],
  ['결정자 강등(grant 없음)', okAgent, { role: 'MEMBER', autoExecGrants: {} }],
  ['grant 해제', okAgent, okMember],
  ['다른 scope 만 grant', okAgent, { role: 'ADMIN', autoExecGrants: { 'finance:write': {} } }],
  ['결정자 제거', okAgent, null],
])('integration %s → BLOCKED', async (_n, agent, member) => {
  setup(agent, null, member, 'integration')
  const r = await approveAndExecute('a1', 'member1', integrationGate)
  expect(r).toMatchObject({ ok: false, status: 'BLOCKED' })
  expect(tx.agentPendingAction.updateMany).not.toHaveBeenCalled()
})

const userGate = { autoGate: { kind: 'user' as const, requiredScope: 'sellerhub:write' } }

test('user: 에이전트·토큰 행 없이 결정자 SpaceMember 행만 잠그고 소속·역할을 확인해 실행', async () => {
  tx.$queryRaw.mockResolvedValueOnce([trustedMember])
  const r = await approveAndExecute('a1', 'member1', userGate)
  expect(r).toMatchObject({ ok: true, status: 'EXECUTED' })
  expect(tx.$queryRaw).toHaveBeenCalledTimes(1)
  expect(String(tx.$queryRaw.mock.calls[0][0])).toContain('SpaceMember')
  expect(String(tx.$queryRaw.mock.calls[0][0])).toContain('FOR UPDATE')
})

test.each([
  ['결정자 제거', null],
  ['MEMBER 역할(ADMIN 필요, grant 없음)', { role: 'MEMBER', autoExecGrants: {} }],
  ['ADMIN 이어도 grant 없음', okMember],
  ['grant 해제 직후(사전 검사 통과 뒤)', { role: 'ADMIN', autoExecGrants: {} }],
])('user %s → BLOCKED', async (_n, member) => {
  tx.$queryRaw.mockResolvedValueOnce(member ? [member] : [])
  const r = await approveAndExecute('a1', 'member1', userGate)
  expect(r).toMatchObject({ ok: false, status: 'BLOCKED' })
  expect(tx.agentPendingAction.updateMany).not.toHaveBeenCalled()
})

describe('신뢰 계정(user·integration) 게이트', () => {
  test('MEMBER + grant → ADMIN 요구를 grant 가 대신해 바로 실행, 사전 deciderDenial 에도 scope 를 넘긴다', async () => {
    tx.$queryRaw.mockResolvedValueOnce([memberGranted])
    const r = await approveAndExecute('a1', 'member1', userGate)
    expect(r).toMatchObject({ ok: true, status: 'EXECUTED' })
    expect(deciderDenial).toHaveBeenCalledWith(
      expect.anything(),
      'member1',
      'approve',
      'sellerhub:write'
    )
  })

  test('OWNER 요구 액션(지출 등)은 grant 로 대신하지 않는다 → BLOCKED', async () => {
    ;(requiredDecisionRole as jest.Mock).mockResolvedValueOnce('OWNER')
    tx.$queryRaw.mockResolvedValueOnce([{ role: 'ADMIN', autoExecGrants: grant }])
    const r = await approveAndExecute('a1', 'member1', userGate)
    expect(r).toMatchObject({ ok: false, status: 'BLOCKED' })
    expect(tx.agentPendingAction.updateMany).not.toHaveBeenCalled()
  })

  test('하루 한도(기본 50) 도달 → BLOCKED, 집계는 같은 트랜잭션에서 결정자·바로 실행·KST 오늘 기준', async () => {
    tx.agentPendingAction.count.mockResolvedValue(50)
    tx.$queryRaw.mockResolvedValueOnce([trustedMember])
    const r = await approveAndExecute('a1', 'member1', userGate)
    expect(r).toMatchObject({ ok: false, status: 'BLOCKED' })
    expect(tx.agentPendingAction.updateMany).not.toHaveBeenCalled()
    expect(tx.agentPendingAction.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        spaceId: expect.any(String),
        decidedBy: 'member1',
        autoExecuted: true,
        actorType: { in: ['user', 'integration'] },
        status: { in: ['APPROVED', 'EXECUTED', 'FAILED'] },
        decidedAt: { gte: expect.any(Date) },
      }),
    })
  })

  test('한도 49건이면 통과, AGENT_TRUSTED_DAILY_LIMIT 로 조정된다', async () => {
    tx.agentPendingAction.count.mockResolvedValue(49)
    tx.$queryRaw.mockResolvedValueOnce([trustedMember])
    expect(await approveAndExecute('a1', 'member1', userGate)).toMatchObject({ ok: true })
    process.env.AGENT_TRUSTED_DAILY_LIMIT = '49'
    try {
      p.agentPendingAction.findUnique.mockReset()
      p.agentPendingAction.findUnique.mockResolvedValue({
        status: 'PENDING',
        spaceId: 'sp1',
        deckKey: 'd',
        actionType: 't',
        payload: {},
      })
      tx.$queryRaw.mockResolvedValueOnce([trustedMember])
      expect(await approveAndExecute('a1', 'member1', userGate)).toMatchObject({
        ok: false,
        status: 'BLOCKED',
      })
    } finally {
      delete process.env.AGENT_TRUSTED_DAILY_LIMIT
    }
  })

  test('agent 경로는 grant·한도를 보지 않는다', async () => {
    setup(okAgent, okToken)
    expect(await approveAndExecute('a1', 'admin1', agentGate)).toMatchObject({ ok: true })
    expect(tx.agentPendingAction.count).not.toHaveBeenCalled()
  })
})

describe('Deck 이용권·활성 검사', () => {
  const reasonMock = deckUnavailableReason as jest.Mock

  test('수동 승인 — 사전 검사 거부 → BLOCKED, 전이 없이 PENDING 유지', async () => {
    reasonMock.mockResolvedValueOnce('구독 필요')
    const r = await approveAndExecute('a1', 'admin1')
    expect(r).toEqual({ ok: false, status: 'BLOCKED', message: '구독 필요' })
    expect(p.agentPendingAction.updateMany).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
  })

  test('수동 승인 — 사전 검사 통과 뒤 전이 직전 재검사 거부 → BLOCKED, 전이 없음', async () => {
    reasonMock.mockResolvedValueOnce(null).mockResolvedValueOnce('구독 필요')
    const r = await approveAndExecute('a1', 'admin1')
    expect(r).toEqual({ ok: false, status: 'BLOCKED', message: '구독 필요' })
    expect(p.agentPendingAction.updateMany).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
  })

  test('바로 실행 — 사전 검사 거부 → 트랜잭션을 열지 않고 BLOCKED', async () => {
    reasonMock.mockResolvedValueOnce('꺼져 있음')
    const r = await approveAndExecute('a1', 'admin1', agentGate)
    expect(r).toEqual({ ok: false, status: 'BLOCKED', message: '꺼져 있음' })
    expect(p.$transaction).not.toHaveBeenCalled()
  })

  test('바로 실행 — 사전 검사 통과 뒤 트랜잭션 안 재검사 거부 → tx 로 검사, 전이·실행 없음', async () => {
    reasonMock.mockResolvedValueOnce(null).mockResolvedValueOnce('구독 필요')
    setup(okAgent, okToken)
    const r = await approveAndExecute('a1', 'admin1', agentGate)
    expect(r).toEqual({ ok: false, status: 'BLOCKED', message: '구독 필요' })
    // 두 번째 호출은 트랜잭션 클라이언트로(전역 prisma 금지)
    expect(reasonMock.mock.calls[1][2]).toBe(tx)
    expect(tx.agentPendingAction.updateMany).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
  })

  test('작업 자격(turn:) 바로 실행 — 사전 검사 거부 → BLOCKED', async () => {
    p.agentTurnCredential.findUnique.mockResolvedValue({ turnId: 't1', turn: { jobId: null } })
    reasonMock.mockResolvedValueOnce('구독 필요')
    const r = await approveAndExecute('a1', 'admin1', {
      autoGate: {
        kind: 'agent',
        agentId: 'ag1',
        tokenId: 'turn:cred1',
        requiredScope: 'sellerhub:write',
      },
    })
    expect(r).toEqual({ ok: false, status: 'BLOCKED', message: '구독 필요' })
    expect(p.$transaction).not.toHaveBeenCalled()
  })
})

test('외부 반영 액션은 autoGate 로도 전이하지 않는다', async () => {
  isExternalAction.mockReturnValue(true)
  const r = await approveAndExecute('a1', 'admin1', agentGate)
  expect(r).toMatchObject({ ok: false, status: 'BLOCKED' })
  expect(p.$transaction).not.toHaveBeenCalled()
  expect(execute).not.toHaveBeenCalled()
})

test('autoGate 없으면 기존처럼 트랜잭션 없이 전이한다', async () => {
  p.agentPendingAction.updateMany.mockResolvedValue({ count: 1 })
  const r = await approveAndExecute('a1', 'admin1')
  expect(r).toMatchObject({ ok: true })
  expect(p.$transaction).not.toHaveBeenCalled()
  expect(p.agentPendingAction.updateMany.mock.calls[0][0].data).not.toHaveProperty('autoExecuted')
  expect(execute.mock.calls[0][0]).not.toHaveProperty('autoExecuted')
})

// ─── 작업 자격(turn:) 바로 실행 ───────────────────────────────────────────────
// 쿼리 순서(작업 자격): 턴 → 자격 → 에이전트 → 구성원
const turnGate = {
  autoGate: {
    kind: 'agent' as const,
    agentId: 'ag1',
    tokenId: 'turn:cred1',
    requiredScope: 'sellerhub:write',
  },
}
const okTurn = { status: 'RUNNING', agentId: 'ag1', spaceId: 'sp1' }
// 자격 행 조회 — 잠글 턴 id 와 쓰기 직전 재확인(턴 RUNNING·자격 유효)에 같이 쓴다.
const liveCred = {
  turnId: 'turn1',
  revokedAt: null,
  expiresAt: new Date(Date.now() + 3_600_000),
  turn: { status: 'RUNNING' },
}
function setupTurn(over: { turn?: unknown; members?: unknown[]; cred?: unknown } = {}) {
  tx.$queryRaw.mockResolvedValueOnce(
    over.turn === undefined ? [okTurn] : [over.turn].filter(Boolean)
  )
  tx.$queryRaw.mockResolvedValueOnce(
    over.cred === undefined ? [okToken] : [over.cred].filter(Boolean)
  )
  tx.$queryRaw.mockResolvedValueOnce([okAgent])
  tx.$queryRaw.mockResolvedValueOnce(over.members ?? [{ role: 'ADMIN' }])
}

describe('작업 자격 바로 실행', () => {
  beforeEach(() => {
    p.agentTurnCredential.findUnique.mockResolvedValue(liveCred)
    p.agentPendingAction.findUnique.mockReset()
    p.agentPendingAction.findUnique
      .mockResolvedValueOnce({
        status: 'PENDING',
        spaceId: 'sp1',
        deckKey: 'd',
        actionType: 't',
        payload: {},
        requesterUserId: 'req1',
      })
      .mockResolvedValueOnce({
        actionType: 't',
        spaceId: 'sp1',
        actorType: 'agent',
        actorId: 'ag1',
        actorTokenId: 'turn:cred1',
        requesterUserId: 'req1',
        workId: 'w',
        payload: {},
      })
    tx.agentPendingAction.findUniqueOrThrow.mockResolvedValue({
      actionType: 't',
      spaceId: 'sp1',
      actorType: 'agent',
      actorId: 'ag1',
      actorTokenId: 'turn:cred1',
      requesterUserId: 'req1',
      workId: 'w',
      payload: { a: 1 },
    })
    tx.agentPendingAction.update.mockResolvedValue({})
    tx.spaceAgent.findFirst.mockResolvedValue({ name: '에밀리' })
    executeInTx.mockClear()
  })

  test('플래그 꺼짐: 턴·자격·에이전트·구성원 순으로 잠그고 기존처럼 트랜잭션 밖에서 execute 한다', async () => {
    setupTurn()
    const r = await approveAndExecute('a1', 'admin1', turnGate)
    expect(r).toMatchObject({ ok: true, status: 'EXECUTED' })
    const sqls = tx.$queryRaw.mock.calls.map((c) => String(c[0]))
    expect(sqls).toHaveLength(4)
    expect(sqls[0]).toContain('"AgentTurn"')
    expect(sqls[1]).toContain('"AgentTurnCredential"')
    expect(sqls[2]).toContain('"SpaceAgentIdentity"')
    expect(sqls[3]).toContain('"SpaceMember"')
    for (const q of sqls) expect(q).toContain('FOR UPDATE')
    expect(execute).toHaveBeenCalledTimes(1)
  })

  test.each([
    ['턴이 끝남', { ...liveCred, turn: { status: 'FAILED' } }],
    ['자격 폐기', { ...liveCred, revokedAt: new Date() }],
    ['자격 만료', { ...liveCred, expiresAt: new Date(Date.now() - 1000) }],
  ])('플래그 꺼짐: 게이트 뒤 쓰기 직전에 %s → 실행하지 않고 FAILED', async (_n, cred) => {
    setupTurn()
    // 첫 호출(잠글 턴 id)은 살아 있고, 쓰기 직전 재확인에서 닫혀 있다
    p.agentTurnCredential.findUnique.mockResolvedValueOnce(liveCred).mockResolvedValueOnce(cred)
    const r = await approveAndExecute('a1', 'admin1', turnGate)
    expect(r).toMatchObject({ ok: false, status: 'FAILED' })
    expect(execute).not.toHaveBeenCalled()
  })

  test('플래그 꺼짐이어도 executeInTx 가 있으면 게이트 트랜잭션 안에서 실행한다(감사 행은 트랜잭션 전에)', async () => {
    mockDefs.current = { paramsSchema: { parse: (v: unknown) => v }, execute, executeInTx }
    setupTurn()
    const order: string[] = []
    ;(startToolAudit as jest.Mock).mockImplementationOnce(async () => {
      order.push('audit')
      return 'aud1'
    })
    p.$transaction.mockImplementationOnce((fn: (t: typeof tx) => unknown) => {
      order.push('tx')
      return fn(tx)
    })
    const r = await approveAndExecute('a1', 'admin1', turnGate)
    expect(r).toMatchObject({ ok: true, status: 'EXECUTED', result: { planId: 'pl-tx' } })
    expect(executeInTx).toHaveBeenCalledWith(tx, expect.anything(), { a: 1 })
    expect(execute).not.toHaveBeenCalled()
    expect(order).toEqual(['audit', 'tx'])
    mockDefs.current = null
  })

  test('executeInTx 게이트가 닫히면 만든 감사 행을 denied 로 마무리한다', async () => {
    mockDefs.current = { paramsSchema: { parse: (v: unknown) => v }, execute, executeInTx }
    setupTurn({ turn: { ...okTurn, status: 'FAILED' } })
    const r = await approveAndExecute('a1', 'admin1', turnGate)
    expect(r).toMatchObject({ ok: false, status: 'BLOCKED' })
    expect(finishToolAudit).toHaveBeenCalledWith(
      'aud1',
      expect.objectContaining({ outcome: 'denied' })
    )
    mockDefs.current = null
  })

  describe('Job 이 있는 턴', () => {
    const withJob = () =>
      p.agentTurnCredential.findUnique.mockResolvedValue({
        ...liveCred,
        turn: { status: 'RUNNING', jobId: 'job1' },
      })

    test('Job 을 가장 먼저(턴보다 앞) 잠그고, 진행 중이면 실행한다', async () => {
      mockDefs.current = { paramsSchema: { parse: (v: unknown) => v }, execute, executeInTx }
      withJob()
      tx.$queryRaw.mockResolvedValueOnce([{ status: 'RUNNING' }])
      setupTurn()
      const r = await approveAndExecute('a1', 'admin1', turnGate)
      expect(r).toMatchObject({ ok: true, status: 'EXECUTED' })
      const sqls = tx.$queryRaw.mock.calls.map((c) => String(c[0]))
      expect(sqls[0]).toContain('"AgentJob"')
      expect(sqls[0]).toContain('FOR UPDATE')
      expect(sqls[1]).toContain('"AgentTurn"')
    })

    test('플래그 꺼짐이어도 Job 턴의 executeInTx 없는 액션은 바로 실행하지 않는다(전이 없이 BLOCKED)', async () => {
      withJob()
      tx.$queryRaw.mockResolvedValueOnce([{ status: 'RUNNING' }])
      setupTurn()
      const r = await approveAndExecute('a1', 'admin1', turnGate)
      expect(r).toMatchObject({ ok: false, status: 'BLOCKED' })
      expect(tx.agentPendingAction.updateMany).not.toHaveBeenCalled()
      expect(execute).not.toHaveBeenCalled()
    })

    test('Job 이 CANCELED(자격·턴은 살아 있음) → BLOCKED, 전이·실행 없음', async () => {
      withJob()
      tx.$queryRaw.mockResolvedValueOnce([{ status: 'CANCELED' }])
      setupTurn()
      const r = await approveAndExecute('a1', 'admin1', turnGate)
      expect(r).toMatchObject({ ok: false, status: 'BLOCKED' })
      expect(tx.agentPendingAction.updateMany).not.toHaveBeenCalled()
      expect(execute).not.toHaveBeenCalled()
    })
  })

  test.each([
    ['턴이 RUNNING 이 아님', { turn: { ...okTurn, status: 'FAILED' } }],
    ['턴 행 없음', { turn: null }],
    ['턴이 다른 에이전트 것', { turn: { ...okTurn, agentId: 'other' } }],
    ['자격 폐기', { cred: { revokedAt: new Date(), expiresAt: null } }],
  ])('플래그 꺼짐에서도 %s → BLOCKED, 전이·실행 없음', async (_n, over) => {
    setupTurn(over as never)
    const r = await approveAndExecute('a1', 'admin1', turnGate)
    expect(r).toMatchObject({ ok: false, status: 'BLOCKED' })
    expect(tx.agentPendingAction.updateMany).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
  })

  describe('AGENT_ROLE_CEILING 켬', () => {
    beforeEach(() => {
      process.env.AGENT_ROLE_CEILING = '1'
      mockDefs.current = {
        paramsSchema: { parse: (v: unknown) => v },
        execute,
        executeInTx,
      }
    })

    test('ADMIN 요청자 → 게이트 트랜잭션 안에서 executeInTx 로 실행·EXECUTED 기록', async () => {
      setupTurn({
        members: [
          { userId: 'admin1', role: 'ADMIN' },
          { userId: 'req1', role: 'ADMIN' },
        ],
      })
      const r = await approveAndExecute('a1', 'admin1', turnGate)
      expect(r).toMatchObject({ ok: true, status: 'EXECUTED', result: { planId: 'pl-tx' } })
      expect(executeInTx).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({ autoExecuted: true, actorName: '에밀리', deciderId: 'admin1' }),
        { a: 1 }
      )
      expect(execute).not.toHaveBeenCalled()
      expect(tx.agentPendingAction.update.mock.calls[0][0].data).toMatchObject({
        status: 'EXECUTED',
      })
      // 구성원 두 행은 userId 순으로 한 번에 잠근다
      const memberSql = String(tx.$queryRaw.mock.calls[3][0])
      expect(memberSql).toContain('ORDER BY "userId"')
    })

    test('MEMBER 요청자 + ADMIN 필요 액션 → BLOCKED', async () => {
      setupTurn({
        members: [
          { userId: 'admin1', role: 'ADMIN' },
          { userId: 'req1', role: 'MEMBER' },
        ],
      })
      const r = await approveAndExecute('a1', 'admin1', turnGate)
      expect(r).toMatchObject({ ok: false, status: 'BLOCKED' })
      expect(tx.agentPendingAction.updateMany).not.toHaveBeenCalled()
      expect(executeInTx).not.toHaveBeenCalled()
    })

    test('요청자가 구성원이 아님 → BLOCKED', async () => {
      setupTurn({ members: [{ userId: 'admin1', role: 'ADMIN' }] })
      const r = await approveAndExecute('a1', 'admin1', turnGate)
      expect(r).toMatchObject({ ok: false, status: 'BLOCKED' })
    })

    test('executeInTx 가 없는 액션 → 전이 없이 BLOCKED(승인 대기로 남음)', async () => {
      mockDefs.current = { paramsSchema: { parse: (v: unknown) => v }, execute }
      setupTurn({
        members: [
          { userId: 'admin1', role: 'ADMIN' },
          { userId: 'req1', role: 'ADMIN' },
        ],
      })
      const r = await approveAndExecute('a1', 'admin1', turnGate)
      expect(r).toMatchObject({ ok: false, status: 'BLOCKED' })
      expect(tx.agentPendingAction.updateMany).not.toHaveBeenCalled()
      expect(execute).not.toHaveBeenCalled()
    })

    test('executeInTx 가 throw 하면 롤백 뒤 제안을 FAILED 로 닫는다(StaleBaseVersion 이면 멱등 키 해제)', async () => {
      const { StaleBaseVersionError } = jest.requireActual('@/lib/agent/tools/errors')
      for (const [err, expectsKeyNull] of [
        [new StaleBaseVersionError(), true],
        [new Error('boom'), false],
      ] as const) {
        jest.clearAllMocks()
        p.agentPendingAction.updateMany.mockResolvedValue({ count: 1 })
        p.agentPendingAction.findUnique.mockReset()
        p.agentPendingAction.findUnique.mockResolvedValueOnce({
          status: 'PENDING',
          spaceId: 'sp1',
          deckKey: 'd',
          actionType: 't',
          payload: {},
          requesterUserId: 'req1',
        })
        p.agentTurnCredential.findUnique.mockResolvedValue({ turnId: 'turn1' })
        tx.agentPendingAction.updateMany.mockResolvedValue({ count: 1 })
        tx.agentPendingAction.findUniqueOrThrow.mockResolvedValue({
          actionType: 't',
          spaceId: 'sp1',
          actorType: 'agent',
          actorId: 'ag1',
          actorTokenId: 'turn:cred1',
          requesterUserId: 'req1',
          workId: 'w',
          payload: {},
        })
        tx.spaceAgent.findFirst.mockResolvedValue({ name: '에밀리' })
        p.$transaction.mockImplementation((fn: (t: typeof tx) => unknown) => fn(tx))
        executeInTx.mockRejectedValue(err)
        setupTurn({
          members: [
            { userId: 'admin1', role: 'ADMIN' },
            { userId: 'req1', role: 'ADMIN' },
          ],
        })
        const r = await approveAndExecute('a1', 'admin1', turnGate)
        expect(r).toMatchObject({ ok: false, status: 'FAILED' })
        const cleanup = p.agentPendingAction.updateMany.mock.calls[0][0]
        expect(cleanup.where).toEqual({ id: 'a1', status: 'PENDING' })
        expect(cleanup.data).toMatchObject({ status: 'FAILED' })
        expect('idempotencyKey' in cleanup.data).toBe(expectsKeyNull)
      }
    })
  })
})
