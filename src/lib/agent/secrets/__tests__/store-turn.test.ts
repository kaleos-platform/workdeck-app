/** @jest-environment node */
jest.mock('@/lib/prisma', () => ({
  prisma: {
    spaceSecret: { findUnique: jest.fn() },
    spaceAgent: { findUnique: jest.fn() },
    agentToken: { findUnique: jest.fn() },
    agentTurnCredential: { findUnique: jest.fn() },
  },
}))
jest.mock('@/lib/crypto/field-crypto', () => ({
  encryptField: jest.fn(),
  decryptField: jest.fn(() => 'SK'),
}))
import { prisma } from '@/lib/prisma'
import { loadSecretForApproval } from '../store'

const p = prisma as unknown as {
  spaceSecret: { findUnique: jest.Mock }
  spaceAgent: { findUnique: jest.Mock }
  agentToken: { findUnique: jest.Mock }
  agentTurnCredential: { findUnique: jest.Mock }
}
const actor = { type: 'agent' as const, id: 'a1' }
const load = (tokenId: string) => loadSecretForApproval('sp1', 's1', 2, actor, [], tokenId)

describe('proposerStillActive: turn 자격', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    p.spaceSecret.findUnique.mockResolvedValue({
      id: 's1',
      config: {},
      spaceId: 'sp1',
      kind: 'API_KEY',
      revision: 2,
      allowedAgentIds: ['a1'],
      encryptedPayload: 'c',
      iv: 'i',
    })
    p.spaceAgent.findUnique.mockResolvedValue({
      spaceId: 'sp1',
      kind: 'agent',
      status: 'ACTIVE',
      scopes: ['secret:write'],
    })
  })

  it('turn:<id> 이고 작업 종료로 revokedAt 이 있어도 agentId 일치면 통과', async () => {
    p.agentTurnCredential.findUnique.mockResolvedValue({ agentId: 'a1', revokedAt: new Date() })
    await expect(load('turn:cr1')).resolves.toMatchObject({ id: 's1' })
    expect(p.agentTurnCredential.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'cr1' } })
    )
    expect(p.agentToken.findUnique).not.toHaveBeenCalled()
  })

  it('agentId 불일치·행 없음 → 거부', async () => {
    p.agentTurnCredential.findUnique.mockResolvedValue({ agentId: 'other' })
    await expect(load('turn:cr1')).rejects.toThrow('비밀값이 바뀌어')
    p.agentTurnCredential.findUnique.mockResolvedValue(null)
    await expect(load('turn:cr1')).rejects.toThrow('비밀값이 바뀌어')
  })

  it('에이전트 비활성화면 turn 자격이어도 거부(긴급 차단)', async () => {
    p.agentTurnCredential.findUnique.mockResolvedValue({ agentId: 'a1' })
    p.spaceAgent.findUnique.mockResolvedValue({
      spaceId: 'sp1',
      kind: 'agent',
      status: 'DISABLED',
      scopes: ['secret:write'],
    })
    await expect(load('turn:cr1')).rejects.toThrow('비밀값이 바뀌어')
  })
})
