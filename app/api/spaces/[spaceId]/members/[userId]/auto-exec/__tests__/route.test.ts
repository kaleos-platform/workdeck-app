/** @jest-environment node */
jest.mock('@/lib/prisma', () => ({ prisma: { $transaction: jest.fn() } }))
jest.mock('@/lib/agent/identity/space-admin', () => ({ requireSpaceOwner: jest.fn() }))
jest.mock('@/lib/auth/mfa', () => ({ requireAal2: jest.fn() }))
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireSpaceOwner } from '@/lib/agent/identity/space-admin'
import { requireAal2 } from '@/lib/auth/mfa'
import { PATCH } from '../route'

const tx = {
  $queryRaw: jest.fn(),
  spaceMember: { update: jest.fn() },
  adminAuditLog: { create: jest.fn() },
}
const $transaction = prisma.$transaction as jest.Mock

const call = (body: unknown) =>
  PATCH(
    new NextRequest('http://t/api/spaces/sp1/members/u2/auto-exec', {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ spaceId: 'sp1', userId: 'u2' }) }
  )

beforeEach(() => {
  jest.clearAllMocks()
  ;(requireSpaceOwner as jest.Mock).mockResolvedValue({ userId: 'owner1', role: 'OWNER' })
  ;(requireAal2 as jest.Mock).mockResolvedValue(null)
  $transaction.mockImplementation((fn: (t: typeof tx) => unknown) => fn(tx))
  tx.$queryRaw.mockResolvedValue([
    { id: 'm2', autoExecGrants: { 'ads:write': { grantedBy: 'old', grantedAt: 'T0' } } },
  ])
  tx.spaceMember.update.mockResolvedValue({})
  tx.adminAuditLog.create.mockResolvedValue({})
})

const written = () => tx.spaceMember.update.mock.calls[0][0].data.autoExecGrants

it('OWNER 가 아니면 403, 트랜잭션을 열지 않는다', async () => {
  ;(requireSpaceOwner as jest.Mock).mockResolvedValue({
    error: NextResponse.json({}, { status: 403 }),
  })
  expect((await call({ changes: { 'ads:write': true } })).status).toBe(403)
  expect($transaction).not.toHaveBeenCalled()
})

it('OWNER 라도 MFA(aal2) 미충족이면 거부', async () => {
  ;(requireAal2 as jest.Mock).mockResolvedValue(NextResponse.json({}, { status: 403 }))
  expect((await call({ changes: { 'ads:write': true } })).status).toBe(403)
  expect(requireAal2).toHaveBeenCalledWith({ ignoreUserFlag: true })
  expect($transaction).not.toHaveBeenCalled()
})

it.each([
  [{ changes: { 'secret:read': true } }],
  [{ changes: { 'ads:write': true, 'secret:env': false } }],
  [{ changes: { 'nope:write': true } }],
  [{ changes: { 'ads:write': 'yes' } }],
  [{ changes: {} }],
  [{ scopes: ['ads:write'] }],
  [{}],
])('잘못된 scope·형식 %j → 400, 쓰지 않는다', async (body) => {
  expect((await call(body)).status).toBe(400)
  expect($transaction).not.toHaveBeenCalled()
})

it('다른 Space 구성원(대상 행 없음) → 404, 쓰지 않는다', async () => {
  tx.$queryRaw.mockResolvedValue([])
  expect((await call({ changes: { 'ads:write': true } })).status).toBe(404)
  expect(tx.spaceMember.update).not.toHaveBeenCalled()
  expect(tx.adminAuditLog.create).not.toHaveBeenCalled()
})

it('대상 행을 FOR UPDATE 로 잠그고 변경분만 적용하며 같은 트랜잭션에서 감사 기록을 남긴다', async () => {
  const res = await call({ changes: { 'sellerhub:write': true, 'finance:write': true } })
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({
    scopes: ['ads:write', 'sellerhub:write', 'finance:write'],
  })
  expect(String(tx.$queryRaw.mock.calls[0][0])).toContain('FOR UPDATE')
  expect(Object.keys(written()).sort()).toEqual(['ads:write', 'finance:write', 'sellerhub:write'])
  expect(written()['finance:write']).toEqual({ grantedBy: 'owner1', grantedAt: expect.any(String) })
  expect(tx.adminAuditLog.create.mock.calls[0][0].data).toMatchObject({
    actorUserId: 'owner1',
    targetType: 'SpaceMember',
    targetId: 'm2',
    meta: {
      spaceId: 'sp1',
      userId: 'u2',
      before: ['ads:write'],
      after: ['ads:write', 'sellerhub:write', 'finance:write'],
    },
  })
  expect($transaction).toHaveBeenCalledTimes(1)
})

it('false 는 해제, 보내지 않은 키(레거시·화면 밖 포함)는 그대로 둔다', async () => {
  tx.$queryRaw.mockResolvedValue([
    {
      id: 'm2',
      autoExecGrants: { 'ads:write': { grantedBy: 'old' }, 'meta:write': {}, 'slack:write': {} },
    },
  ])
  const res = await call({ changes: { 'ads:write': false } })
  expect(Object.keys(written()).sort()).toEqual(['meta:write', 'slack:write'])
  expect((await res.json()).scopes).toEqual(['meta:write', 'slack:write'])
})

it('이미 유효한 grant 에 true 면 기존 항목(부여자·시각)을 유지한다', async () => {
  await call({ changes: { 'ads:write': true } })
  expect(written()['ads:write']).toEqual({ grantedBy: 'old', grantedAt: 'T0' })
})

it('값이 null·false 인 키는 꺼진 것으로 보고 true 면 새 항목을 쓴다', async () => {
  tx.$queryRaw.mockResolvedValue([
    { id: 'm2', autoExecGrants: { 'ads:write': null, 'meta:write': false } },
  ])
  const res = await call({ changes: { 'ads:write': true } })
  expect(written()['ads:write']).toEqual({ grantedBy: 'owner1', grantedAt: expect.any(String) })
  expect((await res.json()).scopes).toEqual(['ads:write'])
  expect(tx.adminAuditLog.create.mock.calls[0][0].data.meta).toMatchObject({ before: [] })
})

it('감사 쓰기가 실패하면 오류가 전파돼 트랜잭션이 롤백된다(grant 확정 없음)', async () => {
  tx.adminAuditLog.create.mockRejectedValue(new Error('audit down'))
  await expect(call({ changes: { 'ads:write': true } })).rejects.toThrow('audit down')
  // 한 $transaction 콜백 안에서 던졌으므로 Prisma 가 update 도 롤백한다.
  expect($transaction).toHaveBeenCalledTimes(1)
})
