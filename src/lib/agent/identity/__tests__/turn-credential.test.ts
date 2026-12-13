/** @jest-environment node */
jest.mock('@/lib/prisma', () => ({
  prisma: {
    agentTurnCredential: { create: jest.fn(), findUnique: jest.fn(), updateMany: jest.fn() },
    agentToken: { findUnique: jest.fn() },
    spaceMember: { findUnique: jest.fn() },
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn(),
  },
}))

import { prisma } from '@/lib/prisma'
import { hashWorkerToken } from '@/lib/worker-auth'
import { maskSecrets } from '@/lib/agent/audit'
import { verifyAgentToken } from '../agent-token'
import {
  issueTurnCredential,
  revokeTurnCredential,
  TURN_CREDENTIAL_MAX_MS,
  TURN_TOKEN_PREFIX,
  revalidateTurnScopes,
  turnScopes,
  turnScopesFor,
  verifyTurnCredential,
} from '../turn-credential'

const p = prisma as unknown as {
  agentTurnCredential: { create: jest.Mock; findUnique: jest.Mock; updateMany: jest.Mock }
  spaceMember: { findUnique: jest.Mock }
  $queryRaw: jest.Mock
}
const NOW = new Date('2026-12-07T00:00:00Z')
const CID = 'c'.repeat(25)
const SECRET = 's'.repeat(43)
const RAW = `${TURN_TOKEN_PREFIX}${CID}.${SECRET}`

function row(over: Record<string, unknown> = {}, turnOver: Record<string, unknown> = {}) {
  return {
    id: CID,
    agentId: 'ag1',
    secretHash: hashWorkerToken(SECRET),
    expiresAt: new Date(NOW.getTime() + 60_000),
    revokedAt: null,
    turn: {
      id: 't1',
      agentId: 'ag1',
      spaceId: 'sp1',
      status: 'RUNNING',
      deadlineAt: new Date(NOW.getTime() + 60_000),
      workId: 'wk_t1',
      requesterUserId: 'u1',
      requesterSlackUserId: 'U123',
      untrustedContext: false,
      ...turnOver,
    },
    agent: {
      id: 'ag1',
      spaceId: 'sp1',
      kind: 'agent',
      status: 'ACTIVE',
      scopes: ['sellerhub:write', 'secret:read'],
    },
    ...over,
  }
}

describe('turn-credential', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    p.agentTurnCredential.updateMany.mockResolvedValue({ count: 1 })
    p.spaceMember.findUnique.mockResolvedValue({ role: 'ADMIN' })
    delete process.env.AGENT_ROLE_CEILING
  })

  it('verifyAgentToken 은 wdk_turn_ 토큰을 null 로 거부', async () => {
    expect(await verifyAgentToken(RAW)).toBeNull()
  })

  it('verifyTurnCredential: RUNNING·기한 전 → principal(turn, tokenId=turn:<id>)', async () => {
    p.agentTurnCredential.findUnique.mockResolvedValue(row())
    expect(await verifyTurnCredential(RAW, NOW)).toEqual({
      spaceId: 'sp1',
      actor: { type: 'agent', id: 'ag1' },
      scopes: ['sellerhub:write', 'secret:read'],
      requesterUserId: 'u1',
      tokenId: `turn:${CID}`,
      turn: {
        id: 't1',
        workId: 'wk_t1',
        requesterUserId: 'u1',
        requesterSlackUserId: 'U123',
        untrustedContext: false,
      },
    })
  })

  it.each(['DONE', 'FAILED', 'QUEUED'])('verifyTurnCredential: 작업 %s → null', async (status) => {
    p.agentTurnCredential.findUnique.mockResolvedValue(row({}, { status }))
    expect(await verifyTurnCredential(RAW, NOW)).toBeNull()
  })

  it('verifyTurnCredential: 작업 기한 지남 → null', async () => {
    p.agentTurnCredential.findUnique.mockResolvedValue(row({}, { deadlineAt: NOW }))
    expect(await verifyTurnCredential(RAW, NOW)).toBeNull()
  })

  it('verifyTurnCredential: revokedAt 있으면 null, expiresAt 지나면 null', async () => {
    p.agentTurnCredential.findUnique.mockResolvedValue(row({ revokedAt: NOW }))
    expect(await verifyTurnCredential(RAW, NOW)).toBeNull()
    p.agentTurnCredential.findUnique.mockResolvedValue(row({ expiresAt: NOW }))
    expect(await verifyTurnCredential(RAW, NOW)).toBeNull()
  })

  it('verifyTurnCredential: 비밀 불일치·에이전트 비활성·작업 에이전트 불일치·형식 오류 → null', async () => {
    p.agentTurnCredential.findUnique.mockResolvedValue(row())
    expect(
      await verifyTurnCredential(`${TURN_TOKEN_PREFIX}${CID}.${'x'.repeat(43)}`, NOW)
    ).toBeNull()
    expect(await verifyTurnCredential('wdk_turn_garbage', NOW)).toBeNull()
    p.agentTurnCredential.findUnique.mockResolvedValue(
      row({ agent: { ...row().agent, status: 'DISABLED' } })
    )
    expect(await verifyTurnCredential(RAW, NOW)).toBeNull()
    p.agentTurnCredential.findUnique.mockResolvedValue(row({}, { agentId: 'other' }))
    expect(await verifyTurnCredential(RAW, NOW)).toBeNull()
    p.agentTurnCredential.findUnique.mockResolvedValue(row({}, { spaceId: 'other-space' }))
    expect(await verifyTurnCredential(RAW, NOW)).toBeNull()
  })

  it('issueTurnCredential: expiresAt ≤ now+30분, 형식·해시 저장', async () => {
    p.agentTurnCredential.create.mockResolvedValue({ id: CID })
    const far = new Date(Date.now() + 24 * 3600_000)
    const r = await issueTurnCredential({ id: 't1', agentId: 'ag1', deadlineAt: far })
    expect(r.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + TURN_CREDENTIAL_MAX_MS)
    expect(r.token).toMatch(/^wdk_turn_c{25}\.[A-Za-z0-9_-]{43}$/)
    const data = p.agentTurnCredential.create.mock.calls[0][0].data
    expect(data.secretHash).toBe(hashWorkerToken(r.token.split('.')[1]))
    expect(JSON.stringify(data)).not.toContain(r.token.split('.')[1] + '"')
    const near = new Date(Date.now() + 60_000)
    const r2 = await issueTurnCredential({ id: 't1', agentId: 'ag1', deadlineAt: near })
    expect(r2.expiresAt).toEqual(near)
  })

  it('untrusted turn: scopes 에 secret:* 없음, tokenId 없음', async () => {
    p.agentTurnCredential.findUnique.mockResolvedValue(row({}, { untrustedContext: true }))
    const pr = await verifyTurnCredential(RAW, NOW)
    expect(pr?.scopes).toEqual(['sellerhub:write'])
    expect(pr?.tokenId).toBeUndefined()
    expect(pr?.turn?.untrustedContext).toBe(true)
    expect(turnScopes(['secret:env', 'ads:read'], true)).toEqual(['ads:read'])
    expect(turnScopes(['secret:env', 'ads:read'], false)).toEqual(['secret:env', 'ads:read'])
  })

  it('revokeTurnCredential: tx 가 있으면 tx 로, 이미 폐기돼도 안전', async () => {
    const tx = { agentTurnCredential: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) } }
    await revokeTurnCredential('t1', tx as never)
    expect(tx.agentTurnCredential.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { turnId: 't1', revokedAt: null } })
    )
    expect(p.agentTurnCredential.updateMany).not.toHaveBeenCalled()
    await revokeTurnCredential('t1')
    expect(p.agentTurnCredential.updateMany).toHaveBeenCalledTimes(1)
  })

  it('maskSecrets: wdk_turn_ 가림', () => {
    expect(maskSecrets(`token ${RAW} end`)).toBe('token [redacted] end')
  })
})

describe('turnScopesFor — 요청자 역할 상한', () => {
  const agentScopes = ['sellerhub:write', 'secret:read', 'finance:read'] as const
  afterEach(() => {
    delete process.env.AGENT_ROLE_CEILING
  })

  it('플래그가 꺼져 있으면 역할 교차를 하지 않는다(role 이 없어도)', () => {
    expect(
      turnScopesFor({ agentScopes: [...agentScopes], untrusted: false, requesterRole: null })
    ).toEqual(agentScopes)
  })

  it('플래그가 켜지면 MEMBER 는 secret:* 를 잃고 ADMIN·OWNER 는 그대로다', () => {
    process.env.AGENT_ROLE_CEILING = '1'
    const a = { agentScopes: [...agentScopes], untrusted: false }
    expect(turnScopesFor({ ...a, requesterRole: 'MEMBER' })).toEqual([
      'sellerhub:write',
      'finance:read',
    ])
    expect(turnScopesFor({ ...a, requesterRole: 'ADMIN' })).toEqual(agentScopes)
    expect(turnScopesFor({ ...a, requesterRole: 'OWNER' })).toEqual(agentScopes)
  })

  it('플래그가 켜졌는데 role 이 null 이면 빈 배열', () => {
    process.env.AGENT_ROLE_CEILING = '1'
    expect(
      turnScopesFor({ agentScopes: [...agentScopes], untrusted: false, requesterRole: null })
    ).toEqual([])
  })

  it('신뢰할 수 없는 맥락은 역할과 무관하게 secret:* 를 잃는다', () => {
    expect(
      turnScopesFor({ agentScopes: [...agentScopes], untrusted: true, requesterRole: 'ADMIN' })
    ).toEqual(['sellerhub:write', 'finance:read'])
  })
})

describe('verifyTurnCredential — 요청자 구성원 확인', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    delete process.env.AGENT_ROLE_CEILING
  })

  it('요청자가 구성원이 아니면 null(fail closed)', async () => {
    p.agentTurnCredential.findUnique.mockResolvedValue(row())
    p.spaceMember.findUnique.mockResolvedValue(null)
    expect(await verifyTurnCredential(RAW, NOW)).toBeNull()
  })

  it('취소된 Job 의 작업 자격 → null, 진행 중 Job 이거나 Job 이 없으면 통과', async () => {
    p.spaceMember.findUnique.mockResolvedValue({ role: 'ADMIN' })
    p.agentTurnCredential.findUnique.mockResolvedValue(row({}, { job: { status: 'CANCELED' } }))
    expect(await verifyTurnCredential(RAW, NOW)).toBeNull()
    p.agentTurnCredential.findUnique.mockResolvedValue(row({}, { job: { status: 'RUNNING' } }))
    expect(await verifyTurnCredential(RAW, NOW)).not.toBeNull()
    p.agentTurnCredential.findUnique.mockResolvedValue(row({}, { job: null }))
    expect(await verifyTurnCredential(RAW, NOW)).not.toBeNull()
  })

  it('플래그가 켜지면 MEMBER 요청자는 secret:* scope 를 받지 못한다', async () => {
    process.env.AGENT_ROLE_CEILING = '1'
    p.agentTurnCredential.findUnique.mockResolvedValue(row())
    p.spaceMember.findUnique.mockResolvedValue({ role: 'MEMBER' })
    const pr = await verifyTurnCredential(RAW, NOW)
    expect(pr?.scopes).toEqual(['sellerhub:write'])
  })
})

describe('revalidateTurnScopes', () => {
  const base = {
    status: 'RUNNING',
    deadlineAt: new Date(NOW.getTime() + 60_000),
    untrustedContext: false,
    agentStatus: 'ACTIVE',
    agentKind: 'agent',
    agentScopes: ['sellerhub:write', 'secret:read'],
    role: 'ADMIN',
  }
  beforeEach(() => {
    jest.clearAllMocks()
    delete process.env.AGENT_ROLE_CEILING
  })
  afterEach(() => {
    delete process.env.AGENT_ROLE_CEILING
  })

  it('정상 → 에이전트 scope 를 돌려준다', async () => {
    p.$queryRaw.mockResolvedValue([base])
    expect(await revalidateTurnScopes('t1', NOW)).toEqual(['sellerhub:write', 'secret:read'])
    expect(p.$queryRaw).toHaveBeenCalledTimes(1)
  })

  it('Job 이 진행 중이면 통과한다', async () => {
    p.$queryRaw.mockResolvedValue([{ ...base, jobStatus: 'RUNNING' }])
    expect(await revalidateTurnScopes('t1', NOW)).toEqual(['sellerhub:write', 'secret:read'])
  })

  it('플래그가 켜지면 강등된 요청자의 secret:* 가 빠진다', async () => {
    process.env.AGENT_ROLE_CEILING = '1'
    p.$queryRaw.mockResolvedValue([{ ...base, role: 'MEMBER' }])
    expect(await revalidateTurnScopes('t1', NOW)).toEqual(['sellerhub:write'])
  })

  it.each([
    ['행 없음', []],
    ['턴 종료', [{ ...base, status: 'FAILED' }]],
    ['턴 기한 지남', [{ ...base, deadlineAt: NOW }]],
    ['에이전트 비활성', [{ ...base, agentStatus: 'DISABLED' }]],
    ['요청자 구성원 아님', [{ ...base, role: null }]],
    ['Job 취소됨', [{ ...base, jobStatus: 'CANCELED' }]],
  ])('%s → null', async (_n, rows) => {
    p.$queryRaw.mockResolvedValue(rows)
    expect(await revalidateTurnScopes('t1', NOW)).toBeNull()
  })
})
