/** @jest-environment node */
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { getActionDefinition } from '../registry'
import {
  deciderDenial,
  hasAutoExecGrant,
  needsWebReview,
  requiredDecisionRole,
  startOfTodayKst,
  trustedDailyLimit,
} from '../decision-policy'

jest.mock('@/lib/prisma', () => ({
  prisma: { space: { findUnique: jest.fn() }, spaceMember: { findUnique: jest.fn() } },
}))
jest.mock('../registry', () => ({ getActionDefinition: jest.fn() }))

const getDef = getActionDefinition as jest.Mock
const findSpace = prisma.space.findUnique as jest.Mock
const findMember = prisma.spaceMember.findUnique as jest.Mock
const budgetDef = {
  actionType: 'test.budget.raise',
  requiredRole: 'ADMIN',
  paramsSchema: z.object({ amountKrw: z.number() }),
  spendKrw: (p: { amountKrw: number }) => p.amountKrw,
}
const action = (payload: unknown) => ({ spaceId: 's1', actionType: 'test.budget.raise', payload })

beforeEach(() => jest.clearAllMocks())

test('지출 필드가 없는 액션은 정의의 requiredRole', async () => {
  getDef.mockReturnValue({ requiredRole: 'ADMIN', paramsSchema: z.object({}) })
  await expect(requiredDecisionRole(action({}), 'approve')).resolves.toBe('ADMIN')
})

test('미등록 액션은 ADMIN', async () => {
  getDef.mockReturnValue(undefined)
  await expect(requiredDecisionRole(action({}), 'approve')).resolves.toBe('ADMIN')
})

test('승인 한도 초과 = 지출 제안 → OWNER', async () => {
  getDef.mockReturnValue(budgetDef)
  findSpace.mockResolvedValue({ approvalLimitKrw: 100_000 })
  await expect(requiredDecisionRole(action({ amountKrw: 100_001 }), 'approve')).resolves.toBe(
    'OWNER'
  )
})

test('승인 한도 이하 → 기본 역할', async () => {
  getDef.mockReturnValue(budgetDef)
  findSpace.mockResolvedValue({ approvalLimitKrw: 100_000 })
  await expect(requiredDecisionRole(action({ amountKrw: 100_000 }), 'approve')).resolves.toBe(
    'ADMIN'
  )
})

test('승인 한도 미설정(null)은 0 — 금액이 있으면 OWNER', async () => {
  getDef.mockReturnValue(budgetDef)
  findSpace.mockResolvedValue({ approvalLimitKrw: null })
  await expect(requiredDecisionRole(action({ amountKrw: 1 }), 'approve')).resolves.toBe('OWNER')
})

test('payload 해석 불가한 지출 액션은 보수적으로 OWNER', async () => {
  getDef.mockReturnValue(budgetDef)
  await expect(requiredDecisionRole(action({ amountKrw: 'x' }), 'approve')).resolves.toBe('OWNER')
})

test('거부는 금액과 무관하게 기본 역할', async () => {
  getDef.mockReturnValue(budgetDef)
  await expect(requiredDecisionRole(action({ amountKrw: 9e9 }), 'reject')).resolves.toBe('ADMIN')
})

describe('deciderDenial', () => {
  test('Space 구성원이 아니면(예: 레거시 slack:U… 문자열) 거부', async () => {
    getDef.mockReturnValue(undefined)
    findMember.mockResolvedValue(null)
    await expect(deciderDenial(action({}), 'slack:U1', 'approve')).resolves.toContain('구성원')
    expect(findMember.mock.calls[0][0].where).toEqual({
      spaceId_userId: { spaceId: 's1', userId: 'slack:U1' },
    })
  })

  test('MEMBER 는 ADMIN 액션을 결정할 수 없다', async () => {
    getDef.mockReturnValue(undefined)
    findMember.mockResolvedValue({ role: 'MEMBER' })
    await expect(deciderDenial(action({}), 'u', 'approve')).resolves.toContain('ADMIN')
  })

  test('지출 제안을 ADMIN 이 승인 → OWNER 안내', async () => {
    getDef.mockReturnValue(budgetDef)
    findSpace.mockResolvedValue({ approvalLimitKrw: 0 })
    findMember.mockResolvedValue({ role: 'ADMIN' })
    await expect(deciderDenial(action({ amountKrw: 1 }), 'u', 'approve')).resolves.toContain(
      '지출 제안'
    )
  })

  test('지출이 아닌 OWNER 액션(비밀값 요청)은 지출 문구 대신 일반 OWNER 안내', async () => {
    getDef.mockReturnValue({ requiredRole: 'OWNER', paramsSchema: z.object({}) })
    findMember.mockResolvedValue({ role: 'ADMIN' })
    const msg = await deciderDenial(action({}), 'u', 'approve')
    expect(msg).toContain('OWNER(회사 대표 계정)만 승인')
    expect(msg).not.toContain('지출')
  })

  test('OWNER 는 지출 제안 승인 가능, ADMIN 은 일반 액션 승인 가능', async () => {
    getDef.mockReturnValue(budgetDef)
    findSpace.mockResolvedValue({ approvalLimitKrw: 0 })
    findMember.mockResolvedValue({ role: 'OWNER' })
    await expect(deciderDenial(action({ amountKrw: 1 }), 'u', 'approve')).resolves.toBeNull()
    getDef.mockReturnValue(undefined)
    findMember.mockResolvedValue({ role: 'ADMIN' })
    await expect(deciderDenial(action({}), 'u', 'approve')).resolves.toBeNull()
  })
})

describe('신뢰 계정 grant 예외(deciderDenial 4번째 인자)', () => {
  const grants = { 'sellerhub:write': { grantedBy: 'o' } }
  test('바로 실행 경로(scope 전달) + grant → MEMBER 도 ADMIN 요구 통과', async () => {
    getDef.mockReturnValue(undefined)
    findMember.mockResolvedValue({ role: 'MEMBER', autoExecGrants: grants })
    await expect(deciderDenial(action({}), 'u', 'approve', 'sellerhub:write')).resolves.toBeNull()
  })
  test('사람 승인 경로(scope 없음)는 grant 가 있어도 거부', async () => {
    getDef.mockReturnValue(undefined)
    findMember.mockResolvedValue({ role: 'MEMBER', autoExecGrants: grants })
    await expect(deciderDenial(action({}), 'u', 'approve')).resolves.toContain('ADMIN')
  })
  test('다른 scope 의 grant 이거나 OWNER 요구 액션이면 거부', async () => {
    getDef.mockReturnValue(undefined)
    findMember.mockResolvedValue({ role: 'MEMBER', autoExecGrants: grants })
    await expect(deciderDenial(action({}), 'u', 'approve', 'finance:write')).resolves.toContain(
      'ADMIN'
    )
    getDef.mockReturnValue({ requiredRole: 'OWNER', paramsSchema: z.object({}) })
    await expect(deciderDenial(action({}), 'u', 'approve', 'sellerhub:write')).resolves.toContain(
      'OWNER'
    )
  })
})

test('hasAutoExecGrant·trustedDailyLimit·startOfTodayKst', () => {
  expect(hasAutoExecGrant({ a: { grantedBy: 'o' } }, 'a')).toBe(true)
  expect(hasAutoExecGrant({}, 'a')).toBe(false)
  expect(hasAutoExecGrant(null, 'a')).toBe(false)
  expect(hasAutoExecGrant({}, 'toString')).toBe(false)
  expect(trustedDailyLimit()).toBe(50)
  process.env.AGENT_TRUSTED_DAILY_LIMIT = '3'
  expect(trustedDailyLimit()).toBe(3)
  process.env.AGENT_TRUSTED_DAILY_LIMIT = 'abc'
  expect(trustedDailyLimit()).toBe(50)
  delete process.env.AGENT_TRUSTED_DAILY_LIMIT
  // 2026-12-15 16:00Z = 12-16 01:00 KST → 오늘 0시(KST) = 12-15 15:00Z
  expect(startOfTodayKst(new Date('2026-12-15T16:00:00Z')).toISOString()).toBe(
    '2026-12-15T15:00:00.000Z'
  )
  expect(startOfTodayKst(new Date('2026-12-15T14:59:00Z')).toISOString()).toBe(
    '2026-12-14T15:00:00.000Z'
  )
})

describe('needsWebReview', () => {
  it('정의에 조건이 없으면 필요 없음', () => {
    getDef.mockReturnValue({})
    expect(needsWebReview({ actionType: 'x', payload: {} })).toBe(false)
  })
  it('조건 결과를 따른다', () => {
    getDef.mockReturnValue({ requiresWebReview: (p: { n: number }) => p.n > 1 })
    expect(needsWebReview({ actionType: 'x', payload: { n: 2 } })).toBe(true)
    expect(needsWebReview({ actionType: 'x', payload: { n: 1 } })).toBe(false)
  })
  it('조건 판단이 실패하면 웹 확인으로 보낸다', () => {
    getDef.mockReturnValue({
      requiresWebReview: () => {
        throw new Error('bad payload')
      },
    })
    expect(needsWebReview({ actionType: 'x', payload: null })).toBe(true)
  })
})
