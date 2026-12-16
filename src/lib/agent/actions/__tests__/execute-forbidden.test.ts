/** @jest-environment node */
import { prisma } from '@/lib/prisma'
import { deciderDenial, needsWebReview } from '../decision-policy'
import { approveAndExecute, rejectAction } from '../execute'
import { getActionDefinition } from '../registry'

jest.mock('@/lib/prisma', () => ({
  prisma: {
    agentPendingAction: { findUnique: jest.fn(), updateMany: jest.fn(), update: jest.fn() },
    agentPolicyRule: { findMany: jest.fn() },
  },
}))
jest.mock('@/lib/billing/entitlement', () => ({
  deckUnavailableReason: jest.fn().mockResolvedValue(null),
}))
jest.mock('@/lib/agent/audit', () => ({
  startToolAudit: jest.fn().mockResolvedValue('aud1'),
  finishToolAudit: jest.fn(),
  maskSecrets: (t: string) => t,
}))
jest.mock('../registry', () => ({ getActionDefinition: jest.fn() }))
jest.mock('../decision-policy', () => ({
  deciderDenial: jest.fn(),
  needsWebReview: jest.fn().mockReturnValue(false),
  WEB_REVIEW_REQUIRED: '웹 확인 필요',
}))

const p = prisma.agentPendingAction as unknown as { findUnique: jest.Mock; updateMany: jest.Mock }
const denial = deciderDenial as jest.Mock
const policyRules = (prisma as unknown as { agentPolicyRule: { findMany: jest.Mock } })
  .agentPolicyRule.findMany

beforeEach(() => {
  jest.clearAllMocks()
  policyRules.mockResolvedValue([])
  p.findUnique.mockResolvedValue({
    status: 'PENDING',
    spaceId: 's1',
    deckKey: 'finance',
    actionType: 'x',
    payload: {},
  })
})

test('결정 권한이 없으면 FORBIDDEN, 상태 전이 없음(승인)', async () => {
  denial.mockResolvedValue('승인 권한이 없습니다(ADMIN 이상 필요).')
  await expect(approveAndExecute('a1', 'u-member')).resolves.toEqual({
    ok: false,
    status: 'FORBIDDEN',
    message: '승인 권한이 없습니다(ADMIN 이상 필요).',
  })
  expect(p.updateMany).not.toHaveBeenCalled()
  expect(denial).toHaveBeenCalledWith(
    expect.objectContaining({ spaceId: 's1' }),
    'u-member',
    'approve',
    undefined // 사람 승인 경로는 신뢰 계정 예외를 쓰지 않는다
  )
})

test('결정 권한이 없으면 FORBIDDEN, 상태 전이 없음(거부)', async () => {
  denial.mockResolvedValue('이 공간의 구성원만 결정할 수 있습니다.')
  await expect(rejectAction('a1', 'slack:U1')).resolves.toMatchObject({ status: 'FORBIDDEN' })
  expect(p.updateMany).not.toHaveBeenCalled()
})

test('전문 확인이 필요한 액션은 웹 단건 승인 없이는 전이하지 않는다', async () => {
  denial.mockResolvedValue(null)
  ;(needsWebReview as jest.Mock).mockReturnValueOnce(true)
  await expect(approveAndExecute('a1', 'u1')).resolves.toMatchObject({ status: 'BLOCKED' })
  expect(p.updateMany).not.toHaveBeenCalled()
})

test('웹 단건 승인은 전문 확인 검사를 건너뛴다', async () => {
  denial.mockResolvedValue(null)
  ;(needsWebReview as jest.Mock).mockReturnValue(true)
  p.updateMany.mockResolvedValue({ count: 0 })
  await approveAndExecute('a1', 'u1', { webReviewed: true })
  expect(p.updateMany).toHaveBeenCalled()
})

describe('정책 재검사(승인 시점)', () => {
  const { z } = jest.requireActual('zod') as typeof import('zod')
  const execute = jest.fn(async () => ({ done: true }))
  const adDef = {
    actionType: 'meta-ads.campaign.pause',
    paramsSchema: z.object({}),
    execute,
  }
  const quiet = {
    id: 'r1',
    kind: 'ads_quiet_hours',
    params: { startHour: 21, endHour: 8, actionTypePrefixes: ['meta-ads.'] },
    effect: 'reject',
    enabled: true,
  }
  // KST = UTC+9
  const atKst = (h: number) => new Date(Date.UTC(2026, 11, 14, h - 9, 0))

  beforeEach(() => {
    denial.mockResolvedValue(null)
    ;(needsWebReview as jest.Mock).mockReturnValue(false)
    ;(getActionDefinition as jest.Mock).mockReturnValue(adDef)
    p.findUnique.mockResolvedValue({
      status: 'PENDING',
      spaceId: 's1',
      deckKey: 'meta-ads',
      actionType: 'meta-ads.campaign.pause',
      payload: {},
    })
    policyRules.mockResolvedValue([quiet])
    jest.useFakeTimers({ now: atKst(23) })
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  test('승인 시점이 야간이면 BLOCKED, 전이 없이 PENDING 유지', async () => {
    const r = await approveAndExecute('a1', 'u1')
    expect(r).toMatchObject({
      ok: false,
      status: 'BLOCKED',
      message: expect.stringContaining('정책 위반'),
    })
    expect(p.updateMany).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
  })

  test('낮에 다시 승인하면 실행된다', async () => {
    jest.setSystemTime(atKst(12))
    p.updateMany.mockResolvedValue({ count: 1 })
    p.findUnique.mockResolvedValueOnce({
      status: 'PENDING',
      spaceId: 's1',
      deckKey: 'meta-ads',
      actionType: 'meta-ads.campaign.pause',
      payload: {},
    })
    // 게이트 뒤 payload 로드
    p.findUnique.mockResolvedValueOnce({
      actionType: 'meta-ads.campaign.pause',
      spaceId: 's1',
      actorType: 'agent',
      actorId: 'ag1',
      actorTokenId: null,
      requesterUserId: null,
      workId: 'w',
      payload: {},
      baseVersion: null,
    })
    ;(p as unknown as { update: jest.Mock }).update.mockResolvedValue({})
    const r = await approveAndExecute('a1', 'u1')
    expect(p.updateMany).toHaveBeenCalled()
    expect(r.status).not.toBe('BLOCKED')
  })

  test('require_approval 규칙은 바로 실행(autoGate)만 막고 사람 승인은 통과시킨다', async () => {
    policyRules.mockResolvedValue([{ ...quiet, effect: 'require_approval' }])
    const blocked = await approveAndExecute('a1', 'u1', {
      autoGate: { kind: 'user', requiredScope: 'meta:write' },
    })
    expect(blocked).toMatchObject({ ok: false, status: 'BLOCKED' })
    expect((blocked as { message: string }).message).toContain('승인이 필요')
    p.updateMany.mockResolvedValue({ count: 0 })
    await approveAndExecute('a1', 'u1')
    expect(p.updateMany).toHaveBeenCalled() // 사람 승인은 게이트까지 간다
  })
})
