/** @jest-environment node */
import { NextResponse } from 'next/server'
import { PATCH, DELETE } from '../route'
import { prisma } from '@/lib/prisma'
import { requireAdminPermission, writeAuditLog } from '@/lib/admin/auth'

jest.mock('@/lib/admin/auth', () => ({
  requireAdminPermission: jest.fn(),
  writeAuditLog: jest.fn(),
}))
jest.mock('@/lib/prisma', () => {
  const p = {
    serviceNotice: { findUnique: jest.fn(), update: jest.fn(), delete: jest.fn() },
    $transaction: jest.fn(),
  }
  p.$transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(p))
  return { prisma: p }
})

const ctx = { params: Promise.resolve({ id: 'n1' }) }
const patch = (body: unknown) =>
  PATCH(
    new Request('https://admin.test/api/admin/notices/n1', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    ctx
  )

beforeEach(() => {
  jest.clearAllMocks()
  jest
    .mocked(requireAdminPermission)
    .mockResolvedValue({ ok: true, user: { id: 'op', email: 'o@x.com' } } as never)
  jest.mocked(prisma.serviceNotice.findUnique).mockResolvedValue({
    id: 'n1',
    startsAt: new Date('2026-12-14T00:00:00Z'),
    endsAt: null,
  } as never)
  jest.mocked(prisma.serviceNotice.update).mockResolvedValue({ id: 'n1' } as never)
  jest.mocked(prisma.serviceNotice.delete).mockResolvedValue({ id: 'n1' } as never)
})

it('권한 없으면 가드 응답', async () => {
  jest.mocked(requireAdminPermission).mockResolvedValue({
    ok: false,
    reason: 'NOT_OPERATOR',
    response: NextResponse.json({}, { status: 404 }),
  } as never)
  expect((await patch({ active: false })).status).toBe(404)
  expect((await DELETE(new Request('https://a.test'), ctx)).status).toBe(404)
  expect(requireAdminPermission).toHaveBeenCalledWith('NOTICES')
})

it('빈 본문·검증 실패 422', async () => {
  expect((await patch({})).status).toBe(422)
  expect((await patch({ linkUrl: 'http://a.com' })).status).toBe(422)
  expect((await patch({ message: 'x'.repeat(201) })).status).toBe(422)
  expect(prisma.serviceNotice.update).not.toHaveBeenCalled()
})

it('기존 시작보다 이른 종료로만 바꾸면 422', async () => {
  expect((await patch({ endsAt: '2026-12-13T00:00:00.000Z' })).status).toBe(422)
})

it('없는 id 404', async () => {
  jest.mocked(prisma.serviceNotice.findUnique).mockResolvedValue(null)
  expect((await patch({ active: false })).status).toBe(404)
  expect((await DELETE(new Request('https://a.test'), ctx)).status).toBe(404)
})

it('수정은 tx 안에서 감사 기록', async () => {
  const r = await patch({ active: false })
  expect(r.status).toBe(200)
  expect(prisma.serviceNotice.update).toHaveBeenCalledWith({
    where: { id: 'n1' },
    data: expect.objectContaining({ active: false, updatedById: 'op' }),
  })
  expect(writeAuditLog).toHaveBeenCalledWith(
    'op',
    'notice.update',
    'serviceNotice',
    'n1',
    expect.any(Object),
    prisma
  )
})

it('삭제는 tx 안에서 감사 기록', async () => {
  const r = await DELETE(new Request('https://a.test'), ctx)
  expect(r.status).toBe(200)
  expect(prisma.serviceNotice.delete).toHaveBeenCalledWith({ where: { id: 'n1' } })
  expect(writeAuditLog).toHaveBeenCalledWith(
    'op',
    'notice.delete',
    'serviceNotice',
    'n1',
    expect.any(Object),
    prisma
  )
})
