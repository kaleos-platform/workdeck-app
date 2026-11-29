/** @jest-environment node */
import { prisma } from '@/lib/prisma'
import { getVerifiedTotpUserIds } from '../mfa-status'
import { addOperator, revokeOperator, updateOperatorPermissions } from '../operators'

jest.mock('server-only', () => ({}))
jest.mock('@/hooks/use-user', () => ({ getUser: jest.fn() }))
jest.mock('@/lib/auth/mfa', () => ({ isAal2Fresh: jest.fn() }))
jest.mock('../mfa-status', () => ({ getVerifiedTotpUserIds: jest.fn() }))
jest.mock('@/lib/prisma', () => {
  const tx = {
    $executeRaw: jest.fn(),
    user: { findUnique: jest.fn(), update: jest.fn(), count: jest.fn() },
    adminAuditLog: { create: jest.fn() },
  }
  return {
    prisma: {
      user: { findFirst: jest.fn(), findMany: jest.fn() },
      $transaction: jest.fn((fn: (t: unknown) => unknown) => fn(tx)),
      __tx: tx,
    },
  }
})

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const tx = (prisma as unknown as { __tx: any }).__tx
const ALL = ['USERS', 'BILLING', 'OPERATORS'] as const
const op = (perms: string[]) => ({ platformRole: 'OPERATOR', adminPermissions: perms })

// findUnique 호출 순서: actor → target
function users(actor: unknown, target?: unknown) {
  tx.user.findUnique.mockReset()
  tx.user.findUnique.mockResolvedValueOnce(actor)
  if (target !== undefined) tx.user.findUnique.mockResolvedValueOnce(target)
}

beforeEach(() => {
  jest.clearAllMocks()
  tx.user.count.mockResolvedValue(1)
  ;(prisma.user.findFirst as jest.Mock).mockResolvedValue({ id: 'new' })
  ;(getVerifiedTotpUserIds as jest.Mock).mockResolvedValue(new Set(['new']))
})

const code = (r: { ok: boolean; code?: string }) => (r.ok ? 'ok' : r.code)

describe('addOperator', () => {
  const input = { email: 'A@x.com', permissions: ['USERS'] as never }
  it('성공 + 감사 로그 + 락 선행', async () => {
    users(op([...ALL]), { id: 'new', email: 'a@x.com', platformRole: null })
    expect(code(await addOperator('actor', input))).toBe('ok')
    expect(tx.$executeRaw).toHaveBeenCalled()
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'new' },
      data: { platformRole: 'OPERATOR', adminPermissions: ['USERS'] },
    })
    expect(tx.adminAuditLog.create.mock.calls[0][0].data).toMatchObject({
      action: 'operator.grant',
      targetType: 'User',
      targetId: 'new',
      meta: { email: 'a@x.com', permissions: ['USERS'] },
    })
  })
  it('이메일 대소문자 무시 조회', async () => {
    users(op([...ALL]), { id: 'new', email: 'a', platformRole: null })
    await addOperator('actor', input)
    expect((prisma.user.findFirst as jest.Mock).mock.calls[0][0].where.email.mode).toBe(
      'insensitive'
    )
  })
  it('없는 이메일 NOT_FOUND', async () => {
    ;(prisma.user.findFirst as jest.Mock).mockResolvedValue(null)
    expect(code(await addOperator('actor', input))).toBe('NOT_FOUND')
  })
  it('이미 운영자', async () => {
    users(op([...ALL]), { id: 'new', email: 'a', platformRole: 'OPERATOR' })
    expect(code(await addOperator('actor', input))).toBe('ALREADY_OPERATOR')
  })
  it('TOTP 미등록·조회 실패는 MFA_NOT_ENROLLED', async () => {
    ;(getVerifiedTotpUserIds as jest.Mock).mockResolvedValue(new Set())
    expect(code(await addOperator('actor', input))).toBe('MFA_NOT_ENROLLED')
    ;(getVerifiedTotpUserIds as jest.Mock).mockResolvedValue(null)
    expect(code(await addOperator('actor', input))).toBe('MFA_NOT_ENROLLED')
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
  it('내가 없는 권한을 추가하면 ESCALATION', async () => {
    users(op(['OPERATORS']), { id: 'new', email: 'a', platformRole: null })
    expect(code(await addOperator('actor', input))).toBe('ESCALATION')
    expect(tx.user.update).not.toHaveBeenCalled()
  })
})

describe('updateOperatorPermissions', () => {
  it('actor 재조회 실패(회수됨) → NOT_FOUND', async () => {
    users({ platformRole: null, adminPermissions: [] })
    expect(code(await updateOperatorPermissions('actor', 't', []))).toBe('NOT_FOUND')
  })
  it('OPERATORS 없는 actor → NOT_FOUND', async () => {
    users(op(['USERS']))
    expect(code(await updateOperatorPermissions('actor', 't', []))).toBe('NOT_FOUND')
  })
  it('비운영자 대상 → NOT_FOUND', async () => {
    users(op([...ALL]), { platformRole: null, adminPermissions: [] })
    expect(code(await updateOperatorPermissions('actor', 't', []))).toBe('NOT_FOUND')
  })
  it('남에게 내가 없는 권한 추가 → ESCALATION', async () => {
    users(op(['OPERATORS']), op([]))
    expect(code(await updateOperatorPermissions('actor', 't', ['BILLING'] as never))).toBe(
      'ESCALATION'
    )
  })
  it('자기 권한 추가 → ESCALATION', async () => {
    users(op(['OPERATORS']), op(['OPERATORS']))
    expect(
      code(await updateOperatorPermissions('actor', 'actor', ['OPERATORS', 'USERS'] as never))
    ).toBe('ESCALATION')
  })
  it('남에게서 내가 없는 권한 빼기 → 성공 + before/after 감사', async () => {
    users(op(['OPERATORS']), op(['OPERATORS', 'BILLING']))
    expect(code(await updateOperatorPermissions('actor', 't', ['OPERATORS'] as never))).toBe('ok')
    expect(tx.adminAuditLog.create.mock.calls[0][0].data).toMatchObject({
      action: 'operator.permissions.update',
      targetId: 't',
      meta: { before: ['OPERATORS', 'BILLING'], after: ['OPERATORS'] },
    })
  })
  it('자기 OPERATORS 회수 → SELF_LOCKOUT', async () => {
    users(op([...ALL]), op([...ALL]))
    expect(code(await updateOperatorPermissions('actor', 'actor', ['USERS'] as never))).toBe(
      'SELF_LOCKOUT'
    )
  })
  it('자기 다른 권한 빼기 → 성공', async () => {
    users(op([...ALL]), op([...ALL]))
    expect(code(await updateOperatorPermissions('actor', 'actor', ['OPERATORS'] as never))).toBe(
      'ok'
    )
  })
  it('변경 후 OPERATORS 보유자 0명 → LAST_OPERATORS_HOLDER', async () => {
    users(op([...ALL]), op(['OPERATORS']))
    tx.user.count.mockResolvedValue(0)
    expect(code(await updateOperatorPermissions('actor', 't', [] as never))).toBe(
      'LAST_OPERATORS_HOLDER'
    )
  })
})

describe('revokeOperator', () => {
  it('성공: 역할·권한 비움 + 감사', async () => {
    users(op([...ALL]), op(['USERS']))
    expect(code(await revokeOperator('actor', 't'))).toBe('ok')
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 't' },
      data: { platformRole: null, adminPermissions: [] },
    })
    expect(tx.adminAuditLog.create.mock.calls[0][0].data).toMatchObject({
      action: 'operator.revoke',
      meta: { before: ['USERS'] },
    })
  })
  it('자기 해제 → SELF_LOCKOUT', async () => {
    users(op([...ALL]), op([...ALL]))
    expect(code(await revokeOperator('actor', 'actor'))).toBe('SELF_LOCKOUT')
  })
  it('비운영자 대상 → NOT_FOUND', async () => {
    users(op([...ALL]), { platformRole: null, adminPermissions: [] })
    expect(code(await revokeOperator('actor', 't'))).toBe('NOT_FOUND')
  })
  it('마지막 보유자 해제 → LAST_OPERATORS_HOLDER', async () => {
    users(op([...ALL]), op(['OPERATORS']))
    tx.user.count.mockResolvedValue(0)
    expect(code(await revokeOperator('actor', 't'))).toBe('LAST_OPERATORS_HOLDER')
  })
})
