/** @jest-environment node */
jest.mock('@/lib/prisma', () => ({ prisma: { $transaction: jest.fn() } }))
jest.mock('@/lib/agent/identity/space-admin', () => ({ requireSpaceOwner: jest.fn() }))
jest.mock('@/lib/auth/mfa', () => ({ requireAal2: jest.fn() }))
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireSpaceOwner } from '@/lib/agent/identity/space-admin'
import { requireAal2 } from '@/lib/auth/mfa'
import { PUT } from '../route'

const tx = {
  $queryRaw: jest.fn(),
  spaceMember: { update: jest.fn() },
  adminAuditLog: { create: jest.fn() },
}
const $transaction = prisma.$transaction as jest.Mock

const call = (body: unknown) =>
  PUT(
    new NextRequest('http://t/api/spaces/sp1/members/u2/auto-exec', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ spaceId: 'sp1', userId: 'u2' }) }
  )

beforeEach(() => {
  jest.clearAllMocks()
  ;(requireSpaceOwner as jest.Mock).mockResolvedValue({ userId: 'owner1', role: 'OWNER' })
  ;(requireAal2 as jest.Mock).mockResolvedValue(null)
  $transaction.mockImplementation((fn: (t: typeof tx) => unknown) => fn(tx))
  tx.$queryRaw.mockResolvedValue([{ id: 'm2', autoExecGrants: { 'ads:write': {} } }])
  tx.spaceMember.update.mockResolvedValue({})
  tx.adminAuditLog.create.mockResolvedValue({})
})

it('OWNER 가 아니면 403, 트랜잭션을 열지 않는다', async () => {
  ;(requireSpaceOwner as jest.Mock).mockResolvedValue({
    error: NextResponse.json({}, { status: 403 }),
  })
  expect((await call({ scopes: ['ads:write'] })).status).toBe(403)
  expect($transaction).not.toHaveBeenCalled()
})

it('OWNER 라도 MFA(aal2) 미충족이면 거부', async () => {
  ;(requireAal2 as jest.Mock).mockResolvedValue(NextResponse.json({}, { status: 403 }))
  expect((await call({ scopes: ['ads:write'] })).status).toBe(403)
  expect(requireAal2).toHaveBeenCalledWith({ ignoreUserFlag: true })
  expect($transaction).not.toHaveBeenCalled()
})

it.each([
  [{ scopes: ['secret:read'] }],
  [{ scopes: ['ads:write', 'secret:env'] }],
  [{ scopes: ['nope:write'] }],
  [{ scopes: 'ads:write' }],
  [{}],
])('잘못된 scope·형식 %j → 400, 쓰지 않는다', async (body) => {
  expect((await call(body)).status).toBe(400)
  expect($transaction).not.toHaveBeenCalled()
})

it('다른 Space 구성원(대상 행 없음) → 404, 쓰지 않는다', async () => {
  tx.$queryRaw.mockResolvedValue([])
  expect((await call({ scopes: ['ads:write'] })).status).toBe(404)
  expect(tx.spaceMember.update).not.toHaveBeenCalled()
  expect(tx.adminAuditLog.create).not.toHaveBeenCalled()
})

it('대상 행을 FOR UPDATE 로 잠그고 grant 를 덮어쓰며 같은 트랜잭션에서 감사 기록을 남긴다', async () => {
  const res = await call({ scopes: ['sellerhub:write', 'sellerhub:write', 'finance:write'] })
  expect(res.status).toBe(200)
  expect(String(tx.$queryRaw.mock.calls[0][0])).toContain('FOR UPDATE')
  const data = tx.spaceMember.update.mock.calls[0][0].data.autoExecGrants
  expect(Object.keys(data).sort()).toEqual(['finance:write', 'sellerhub:write'])
  expect(data['finance:write']).toEqual({ grantedBy: 'owner1', grantedAt: expect.any(String) })
  expect(tx.adminAuditLog.create.mock.calls[0][0].data).toMatchObject({
    actorUserId: 'owner1',
    targetType: 'SpaceMember',
    targetId: 'm2',
    meta: {
      spaceId: 'sp1',
      userId: 'u2',
      before: ['ads:write'],
      after: ['sellerhub:write', 'finance:write'],
    },
  })
  expect($transaction).toHaveBeenCalledTimes(1)
})

it('빈 배열은 해제(빈 객체로 덮어쓴다)', async () => {
  expect((await call({ scopes: [] })).status).toBe(200)
  expect(tx.spaceMember.update.mock.calls[0][0].data.autoExecGrants).toEqual({})
})

it('감사 쓰기가 실패하면 오류가 전파돼 트랜잭션이 롤백된다(grant 확정 없음)', async () => {
  tx.adminAuditLog.create.mockRejectedValue(new Error('audit down'))
  await expect(call({ scopes: ['ads:write'] })).rejects.toThrow('audit down')
  // 한 $transaction 콜백 안에서 던졌으므로 Prisma 가 update 도 롤백한다.
  expect($transaction).toHaveBeenCalledTimes(1)
})
