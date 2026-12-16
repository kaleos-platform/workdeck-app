/** @jest-environment node */
// createPendingAction — 「쓰기 권한 바로 실행」: 내부(external 아님) 액션을 쓰기 scope + 부여자 기록(agent)·인증 구성원(integration)이 있을 때만 승인 없이 실행한다.
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { notifyPendingAction } from '@/lib/slack/notify-pending-action'
import { notifyAutoExecuted, resolveApprovalsTarget } from '@/lib/slack/notify-auto-executed'
import { createPendingAction } from '../create'
import { approveAndExecute } from '../execute'

const mockCheckPolicy = jest.fn(async (..._a: unknown[]): Promise<unknown> => ({ verdict: 'pass' }))
jest.mock('@/lib/agent/policy/check', () => ({
  checkPolicy: (...a: unknown[]) => mockCheckPolicy(...a),
}))
jest.mock('@/lib/prisma', () => ({
  prisma: {
    agentPendingAction: { findUnique: jest.fn(), create: jest.fn(), updateMany: jest.fn() },
    spaceAgent: { findFirst: jest.fn() },
    spaceMember: { findUnique: jest.fn() },
    $transaction: jest.fn(),
  },
}))
jest.mock('@/lib/billing/entitlement', () => ({
  deckUnavailableReason: jest.fn().mockResolvedValue(null),
}))
jest.mock('@/lib/domain', () => ({ buildAppUrl: (p: string) => `https://app.test${p}` }))
jest.mock('@/lib/slack/notify-pending-action', () => ({ notifyPendingAction: jest.fn() }))
jest.mock('@/lib/slack/notify-auto-executed', () => ({
  notifyAutoExecuted: jest.fn(),
  resolveApprovalsTarget: jest.fn(),
}))
jest.mock('../execute', () => ({ approveAndExecute: jest.fn() }))
const mockTouch = jest.fn().mockResolvedValue(undefined)
jest.mock('@/lib/agent/jobs/state', () => ({
  touchJobCardByWorkId: (...a: unknown[]) => mockTouch(...a),
}))
const mockCapture = jest.fn()
const mockSnapshot = jest.fn()
jest.mock('../registry', () => ({
  getActionDefinition: (t: string) => {
    const base = { deckKey: 'seller-hub', paramsSchema: z.object({}), scope: 'sellerhub:write' }
    if (t === 'ext.action') return { ...base, external: true }
    if (t === 'fn.action')
      return {
        ...base,
        paramsSchema: z.object({ learn: z.boolean().optional() }),
        external: (p: { learn?: boolean }) => p.learn !== false,
      }
    if (t === 'ver.action') return { ...base, captureBaseVersion: mockCapture }
    if (t === 'snapver.action')
      return { ...base, captureBaseVersion: mockCapture, snapshot: mockSnapshot }
    if (t === 'auto.action')
      return {
        ...base,
        resultUrl: (r: { planId: string }, c: { spaceId: string }) =>
          `https://app.test/plans/${r.planId}?spaceId=${c.spaceId}`,
      }
    return base
  },
}))

const p = prisma as unknown as {
  agentPendingAction: { findUnique: jest.Mock; create: jest.Mock }
  spaceAgent: { findFirst: jest.Mock }
  spaceMember: { findUnique: jest.Mock }
}
const approve = approveAndExecute as jest.Mock
const notify = notifyPendingAction as jest.Mock
const notifyAuto = notifyAutoExecuted as jest.Mock
const target = resolveApprovalsTarget as jest.Mock
const expiresAt = new Date('2026-11-20T00:00:00Z')
const draft = {
  spaceId: 'sp1',
  actionType: 'auto.action',
  params: {},
  summary: 's',
  source: 'MCP' as const,
  actor: { type: 'agent' as const, id: 'ag1' },
  actorTokenId: 'tok1',
}

const agentRow = {
  scopes: ['sellerhub:write'],
  writeGrants: { 'sellerhub:write': { userId: 'admin1', at: '2026-11-20T00:00:00Z' } },
}

const granted = {
  autoExecGrants: { 'sellerhub:write': { grantedBy: 'owner1', grantedAt: '2026-12-15T00:00:00Z' } },
}

beforeEach(() => {
  jest.clearAllMocks()
  p.agentPendingAction.create.mockResolvedValue({ id: 'a1', spaceId: 'sp1', expiresAt })
  p.spaceAgent.findFirst.mockResolvedValue(agentRow)
  // 신뢰 계정 grant — 기본은 sellerhub:write 지정(없는 경우는 개별 테스트에서 덮어쓴다).
  p.spaceMember.findUnique.mockResolvedValue(granted)
  target.mockResolvedValue({ botToken: 't', botTokenIv: 'i', channelId: 'C1' })
})

test('skipNotify 면 Slack 승인 알림을 보내지 않고, 아니면 보낸다', async () => {
  p.agentPendingAction.create.mockResolvedValue({ id: 'a1', spaceId: 'sp1', expiresAt })
  await createPendingAction({ ...draft, actionType: 'ext.action', skipNotify: true })
  expect(notify).not.toHaveBeenCalled()
  await createPendingAction({ ...draft, actionType: 'ext.action' })
  expect(notify).toHaveBeenCalledWith('a1')
})

test('Job 카드 갱신은 바로 실행이 끝난 뒤, 승인 대기로 남은 제안에만 한다', async () => {
  approve.mockResolvedValue({ ok: true, status: 'EXECUTED', result: { planId: 'pl1' } })
  await createPendingAction({ ...draft, workId: 'w1' })
  expect(mockTouch).not.toHaveBeenCalled() // 이미 실행됨 — 승인 건수가 늘지 않는다
  await createPendingAction({ ...draft, actionType: 'ext.action', workId: 'w1' })
  expect(mockTouch).toHaveBeenCalledTimes(1)
  expect(mockTouch).toHaveBeenCalledWith(expect.anything(), 'w1')
})

test('agent: 쓰기 scope+부여자 → 부여자로 승인·실행, executed + resultUrl, 실행 알림만 보낸다', async () => {
  approve.mockResolvedValue({ ok: true, status: 'EXECUTED', result: { planId: 'pl1' } })
  const res = await createPendingAction(draft)
  expect(approve).toHaveBeenCalledWith('a1', 'admin1', {
    autoGate: { kind: 'agent', agentId: 'ag1', tokenId: 'tok1', requiredScope: 'sellerhub:write' },
  })
  expect(res).toMatchObject({
    status: 'executed',
    actionId: 'a1',
    resultUrl: 'https://app.test/plans/pl1?spaceId=sp1',
    result: { planId: 'pl1' },
  })
  expect(notifyAuto).toHaveBeenCalledWith('a1', {
    resultUrl: 'https://app.test/plans/pl1?spaceId=sp1',
  })
  expect(notify).not.toHaveBeenCalled()
})

test('integration: 지정된(grant) 인증 구성원이 결정자 — Slack 요청자 해석값(requesterUserId)은 쓰지 않는다', async () => {
  p.spaceAgent.findFirst.mockResolvedValue({ scopes: ['sellerhub:write'], writeGrants: {} })
  approve.mockResolvedValue({ ok: true, status: 'EXECUTED', result: { planId: 'pl1' } })
  await createPendingAction({
    ...draft,
    actor: { type: 'integration', id: 'ag1' },
    actorTokenId: null,
    requesterUserId: 'slack-resolved-user',
    authenticatedUserId: 'member1',
  })
  expect(approve).toHaveBeenCalledWith('a1', 'member1', {
    autoGate: { kind: 'integration', agentId: 'ag1', requiredScope: 'sellerhub:write' },
  })
  expect(notifyAuto).toHaveBeenCalled()
})

test.each([
  ['쓰기 scope 없음(읽기만)', { scopes: ['sellerhub:read'], writeGrants: {} }],
  ['부여자 기록 없는 기존 쓰기', { scopes: ['sellerhub:write'], writeGrants: {} }],
  ['null writeGrants', { scopes: ['sellerhub:write'], writeGrants: null }],
])('agent %s → 승인 대기 + 승인 알림', async (_n, agentRow) => {
  p.spaceAgent.findFirst.mockResolvedValue(agentRow)
  const res = await createPendingAction(draft)
  expect(approve).not.toHaveBeenCalled()
  expect(res.status).toBe('pending_approval')
  expect(notify).toHaveBeenCalledWith('a1')
  expect(notifyAuto).not.toHaveBeenCalled()
})

test('user(구성원 본인 세션): grant 가 있으면 에이전트 행 조회 없이 그 구성원이 결정자로 바로 실행', async () => {
  approve.mockResolvedValue({ ok: true, status: 'EXECUTED', result: { planId: 'pl1' } })
  const res = await createPendingAction({
    ...draft,
    actor: { type: 'user', id: 'u1' },
    actorTokenId: null,
    authenticatedUserId: 'u1',
  })
  expect(p.spaceAgent.findFirst).not.toHaveBeenCalled()
  expect(approve).toHaveBeenCalledWith('a1', 'u1', {
    autoGate: { kind: 'user', requiredScope: 'sellerhub:write' },
  })
  expect(res.status).toBe('executed')
  expect(notifyAuto).toHaveBeenCalled()
})

test('user: 인증 구성원이 없거나 행위자와 다르면(웹 POST·Slack 해석값) 승인 대기', async () => {
  for (const authenticatedUserId of [undefined, 'other']) {
    const res = await createPendingAction({
      ...draft,
      actor: { type: 'user', id: 'u1' },
      actorTokenId: null,
      requesterUserId: 'u1',
      authenticatedUserId,
    })
    expect(res.status).toBe('pending_approval')
  }
  expect(approve).not.toHaveBeenCalled()
})

test.each([
  ['grant 없음', { autoExecGrants: {} }],
  ['다른 scope 만 grant', { autoExecGrants: { 'finance:write': { grantedBy: 'o' } } }],
  ['null grants', { autoExecGrants: null }],
  ['구성원 행 없음', null],
])('user/integration %s → 승인 대기(approveAndExecute 호출 없음)', async (_n, member) => {
  p.spaceMember.findUnique.mockResolvedValue(member)
  p.spaceAgent.findFirst.mockResolvedValue({ scopes: ['sellerhub:write'], writeGrants: {} })
  for (const patch of [
    { actor: { type: 'user' as const, id: 'u1' }, actorTokenId: null, authenticatedUserId: 'u1' },
    {
      actor: { type: 'integration' as const, id: 'ag1' },
      actorTokenId: null,
      authenticatedUserId: 'u1',
    },
  ]) {
    const res = await createPendingAction({ ...draft, ...patch })
    expect(res.status).toBe('pending_approval')
  }
  expect(approve).not.toHaveBeenCalled()
  expect(notify).toHaveBeenCalledTimes(2)
})

test('integration + AgentToken(인증 구성원 없음) → 변경 전후 모두 승인 대기', async () => {
  p.spaceAgent.findFirst.mockResolvedValue({ scopes: ['sellerhub:write'], writeGrants: {} })
  const res = await createPendingAction({
    ...draft,
    actor: { type: 'integration', id: 'ag1' },
    actorTokenId: 'tok1',
  })
  expect(res.status).toBe('pending_approval')
  expect(approve).not.toHaveBeenCalled()
})

test('agent 바로 실행은 구성원 grant 와 무관하다(구성원 행을 읽지 않는다)', async () => {
  approve.mockResolvedValue({ ok: true, status: 'EXECUTED', result: { planId: 'pl1' } })
  await createPendingAction(draft)
  expect(p.spaceMember.findUnique).not.toHaveBeenCalled()
  expect(approve).toHaveBeenCalled()
})

test('user 외부 액션 → 승인 대기', async () => {
  const res = await createPendingAction({
    ...draft,
    actionType: 'ext.action',
    actor: { type: 'user', id: 'u1' },
    actorTokenId: null,
    authenticatedUserId: 'u1',
  })
  expect(res.status).toBe('pending_approval')
  expect(approve).not.toHaveBeenCalled()
})

test.each([
  ['외부 액션', { actionType: 'ext.action' }],
  ['learn 기본(함수형 external=true)', { actionType: 'fn.action', params: {} }],
  ['agent 토큰 없음', { actorTokenId: null }],
  [
    'integration 인증 구성원 없음',
    { actor: { type: 'integration' as const, id: 'ag1' }, actorTokenId: null },
  ],
  ['system 행위자', { actor: { type: 'system' as const, id: 'workdeck-agent' } }],
  ['user 행위자', { actor: { type: 'user' as const, id: 'u1' } }],
])('%s → 바로 실행하지 않고 승인 대기', async (_n, patch) => {
  const res = await createPendingAction({ ...draft, ...patch })
  expect(approve).not.toHaveBeenCalled()
  expect(res.status).toBe('pending_approval')
  expect(notify).toHaveBeenCalled()
})

test('함수형 external — learn:false 면 바로 실행', async () => {
  approve.mockResolvedValue({ ok: true, status: 'EXECUTED', result: {} })
  const res = await createPendingAction({
    ...draft,
    actionType: 'fn.action',
    params: { learn: false },
  })
  expect(res.status).toBe('executed')
})

test('Slack 실행 알림 대상 없음 → 바로 실행하지 않고 승인 대기(기존 알림 경로)', async () => {
  target.mockResolvedValue(null)
  const res = await createPendingAction(draft)
  expect(approve).not.toHaveBeenCalled()
  expect(res.status).toBe('pending_approval')
  expect(notify).toHaveBeenCalledWith('a1')
})

test.each([
  ['관리자 강등(FORBIDDEN)', { ok: false, status: 'FORBIDDEN', message: '권한 부족' }, '권한 부족'],
  [
    '게이트 거부(scope 회수·토큰 폐기·결정자 강등)',
    { ok: false, status: 'BLOCKED', message: '바로 실행 조건이 맞지 않습니다' },
    '바로 실행 조건이 맞지 않습니다',
  ],
])('%s → PENDING 유지, 알림 + autoExecuteSkipped', async (_n, outcome, reason) => {
  approve.mockResolvedValue(outcome)
  const res = await createPendingAction(draft)
  expect(res).toMatchObject({ status: 'pending_approval', autoExecuteSkipped: reason })
  expect(notify).toHaveBeenCalledWith('a1')
})

test('정책 reject → 행을 만들지 않고 정책 위반으로 거부', async () => {
  mockCheckPolicy.mockResolvedValueOnce({
    verdict: 'reject',
    reason: '금지어가 포함돼 있습니다: 완치',
  })
  await expect(createPendingAction(draft)).rejects.toThrow(
    '정책 위반: 금지어가 포함돼 있습니다: 완치'
  )
  expect(p.agentPendingAction.create).not.toHaveBeenCalled()
})

test('정책 require_approval → 바로 실행하지 않고 PENDING + 알림', async () => {
  mockCheckPolicy.mockResolvedValueOnce({
    verdict: 'require_approval',
    reason: '광고 변경 금지 시간대',
  })
  const res = await createPendingAction(draft)
  expect(approve).not.toHaveBeenCalled()
  expect(res).toMatchObject({
    status: 'pending_approval',
    autoExecuteSkipped: expect.stringContaining('정책'),
  })
  expect(notify).toHaveBeenCalledWith('a1')
})

test('정책 검사는 파싱된 params 와 정의로 호출된다', async () => {
  approve.mockResolvedValue({ ok: false, status: 'BLOCKED', message: 'm' })
  await createPendingAction(draft)
  expect(mockCheckPolicy).toHaveBeenCalledWith(
    'sp1',
    expect.objectContaining({ deckKey: 'seller-hub' }),
    {}
  )
})

test('captureBaseVersion 결과를 baseVersion 으로 저장한다', async () => {
  mockCapture.mockResolvedValue('v1')
  approve.mockResolvedValue({ ok: false, status: 'BLOCKED', message: 'm' })
  await createPendingAction({ ...draft, actionType: 'ver.action' })
  expect(p.agentPendingAction.create.mock.calls[0][0].data).toMatchObject({ baseVersion: 'v1' })
})

test('captureBaseVersion 이 실패하면 제안을 만들지 않는다', async () => {
  mockCapture.mockRejectedValue(new Error('거래를 찾을 수 없습니다'))
  await expect(createPendingAction({ ...draft, actionType: 'ver.action' })).rejects.toThrow(
    '찾을 수 없습니다'
  )
  expect(p.agentPendingAction.create).not.toHaveBeenCalled()
})

test('snapshot 과 baseVersion 은 같은 RepeatableRead 트랜잭션(tx)에서 한 번씩만 읽는다', async () => {
  const tx = { marker: 'tx' }
  const opts: unknown[] = []
  ;(prisma as unknown as { $transaction: jest.Mock }).$transaction.mockImplementation(
    async (fn: (t: unknown) => unknown, o: unknown) => {
      opts.push(o)
      return fn(tx)
    }
  )
  mockCapture.mockReset()
  mockSnapshot.mockReset()
  mockCapture.mockResolvedValue('v1')
  mockSnapshot.mockResolvedValue({ s: 'x' })
  approve.mockResolvedValue({ ok: false, status: 'BLOCKED', message: 'm' })
  await createPendingAction({ ...draft, actionType: 'snapver.action' })
  expect(opts).toEqual([{ isolationLevel: 'RepeatableRead' }])
  expect(mockCapture).toHaveBeenCalledTimes(1)
  expect(mockSnapshot).toHaveBeenCalledTimes(1)
  expect(mockCapture.mock.calls[0][2]).toBe(tx)
  expect(mockSnapshot.mock.calls[0][2]).toBe(tx)
  expect(p.agentPendingAction.create.mock.calls[0][0].data).toMatchObject({
    baseVersion: 'v1',
    beforeState: { s: 'x' },
  })
})

test('captureBaseVersion 이 없는 액션은 baseVersion 칸을 쓰지 않는다', async () => {
  approve.mockResolvedValue({ ok: false, status: 'BLOCKED', message: 'm' })
  await createPendingAction(draft)
  expect(p.agentPendingAction.create.mock.calls[0][0].data).not.toHaveProperty('baseVersion')
})

test('바로 실행 중 기준 버전 불일치(Stale) → failed + 다시 확인 문구', async () => {
  approve.mockResolvedValue({
    ok: false,
    status: 'FAILED',
    error: '다시 확인 필요: 제안 이후 대상이 바뀌었습니다. 현재 상태를 보고 다시 제안해 주세요',
  })
  const res = await createPendingAction(draft)
  expect(res).toMatchObject({ status: 'failed', error: expect.stringContaining('다시 확인 필요') })
})

test('실행 실패 → failed + error, 실행 알림(실패)만 보낸다', async () => {
  approve.mockResolvedValue({ ok: false, status: 'FAILED', error: '상품 없음' })
  const res = await createPendingAction(draft)
  expect(res).toMatchObject({ status: 'failed', error: '상품 없음' })
  expect(notifyAuto).toHaveBeenCalledWith('a1')
  expect(notify).not.toHaveBeenCalled()
})

test('EXPIRED → expired (DB 재조회 없음)', async () => {
  approve.mockResolvedValue({ ok: false, status: 'EXPIRED', message: 'm' })
  const res = await createPendingAction(draft)
  expect(res.status).toBe('expired')
  expect(p.agentPendingAction.findUnique).not.toHaveBeenCalled()
})

test.each([
  ['APPROVED', 'executing'],
  ['FAILED', 'failed'],
  ['REJECTED', 'rejected'],
  ['EXPIRED', 'expired'],
])('CONFLICT → DB 상태 %s 를 %s 로 응답, 알림 없음', async (dbStatus, expected) => {
  approve.mockResolvedValue({ ok: false, status: 'CONFLICT', message: 'c' })
  p.agentPendingAction.findUnique.mockResolvedValue({
    id: 'a1',
    spaceId: 'sp1',
    expiresAt,
    status: dbStatus,
    actionType: 'auto.action',
    result: null,
    error: 'e',
  })
  const res = await createPendingAction(draft)
  expect(res.status).toBe(expected)
  expect(notify).not.toHaveBeenCalled()
  expect(notifyAuto).not.toHaveBeenCalled()
})

test.each([
  ['EXECUTED', { planId: 'pl9' }, { resultUrl: 'https://app.test/plans/pl9?spaceId=sp1' }],
  ['FAILED', null, undefined],
])('CONFLICT 후 저장된 autoExecuted %s → 실행 알림 보낸다', async (status, result, opts) => {
  approve.mockResolvedValue({ ok: false, status: 'CONFLICT', message: 'c' })
  p.agentPendingAction.findUnique.mockResolvedValue({
    id: 'a1',
    spaceId: 'sp1',
    expiresAt,
    status,
    actionType: 'auto.action',
    result,
    error: 'e',
    autoExecuted: true,
  })
  await createPendingAction(draft)
  expect(notifyAuto.mock.calls[0]).toEqual(opts ? ['a1', opts] : ['a1', {}])
})

test('CONFLICT 후 EXECUTED → executed + 저장된 결과로 resultUrl', async () => {
  approve.mockResolvedValue({ ok: false, status: 'CONFLICT', message: 'c' })
  p.agentPendingAction.findUnique.mockResolvedValue({
    id: 'a1',
    spaceId: 'sp1',
    expiresAt,
    status: 'EXECUTED',
    actionType: 'auto.action',
    result: { planId: 'pl9' },
    error: null,
  })
  const res = await createPendingAction(draft)
  expect(res).toMatchObject({
    status: 'executed',
    resultUrl: 'https://app.test/plans/pl9?spaceId=sp1',
  })
  expect(notify).not.toHaveBeenCalled()
})

test('멱등 경로는 저장된 실제 상태를 반영한다(EXECUTED + resultUrl)', async () => {
  p.agentPendingAction.findUnique.mockResolvedValue({
    id: 'a1',
    spaceId: 'sp1',
    expiresAt,
    status: 'EXECUTED',
    actionType: 'auto.action',
    result: { planId: 'pl1' },
    error: null,
  })
  const res = await createPendingAction({ ...draft, idempotencyKey: 'k' })
  expect(res).toMatchObject({
    status: 'executed',
    resultUrl: 'https://app.test/plans/pl1?spaceId=sp1',
  })
  expect(p.agentPendingAction.create).not.toHaveBeenCalled()
})
