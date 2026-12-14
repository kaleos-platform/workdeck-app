/** @jest-environment node */
import { NextResponse } from 'next/server'
import { GET, POST } from '../route'
import { prisma } from '@/lib/prisma'
import { requireAdminPermission, writeAuditLog } from '@/lib/admin/auth'

jest.mock('@/lib/admin/auth', () => ({
  requireAdminPermission: jest.fn(),
  writeAuditLog: jest.fn(),
}))
jest.mock('@/lib/prisma', () => {
  const p = {
    serviceNotice: { findMany: jest.fn(), create: jest.fn() },
    $transaction: jest.fn(),
  }
  p.$transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(p))
  return { prisma: p }
})

const post = (body: unknown) =>
  POST(
    new Request('https://admin.test/api/admin/notices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  )

beforeEach(() => {
  jest.clearAllMocks()
  jest
    .mocked(requireAdminPermission)
    .mockResolvedValue({ ok: true, user: { id: 'op', email: 'o@x.com' } } as never)
  jest.mocked(prisma.serviceNotice.create).mockResolvedValue({ id: 'n1' } as never)
})

it('권한 없으면 가드 응답 그대로', async () => {
  jest.mocked(requireAdminPermission).mockResolvedValue({
    ok: false,
    reason: 'NOT_OPERATOR',
    response: NextResponse.json({}, { status: 404 }),
  } as never)
  expect((await GET()).status).toBe(404)
  expect((await post({ level: 'INFO', message: 'a' })).status).toBe(404)
  expect(requireAdminPermission).toHaveBeenCalledWith('NOTICES')
  expect(prisma.serviceNotice.create).not.toHaveBeenCalled()
})

it('검증 실패 422', async () => {
  expect((await post({ level: 'INFO', message: '' })).status).toBe(422)
  expect((await post({ level: 'INFO', message: 'x'.repeat(201) })).status).toBe(422)
  expect((await post({ level: 'BAD', message: 'a' })).status).toBe(422)
  expect(prisma.serviceNotice.create).not.toHaveBeenCalled()
})

it('https 아닌 링크 거절', async () => {
  for (const linkUrl of ['http://a.com', 'javascript:alert(1)', 'ftp://a.com'])
    expect((await post({ level: 'INFO', message: 'a', linkUrl })).status).toBe(422)
  expect(prisma.serviceNotice.create).not.toHaveBeenCalled()
})

it('종료가 시작보다 이르면 422', async () => {
  const r = await post({
    level: 'INFO',
    message: 'a',
    startsAt: '2026-12-14T10:00:00.000Z',
    endsAt: '2026-12-14T09:00:00.000Z',
  })
  expect(r.status).toBe(422)
})

it('생성은 같은 트랜잭션에서 감사 기록', async () => {
  const r = await post({ level: 'OUTAGE', message: '장애', linkUrl: 'https://a.com/x' })
  expect(r.status).toBe(201)
  expect(prisma.serviceNotice.create).toHaveBeenCalledWith({
    data: expect.objectContaining({
      level: 'OUTAGE',
      message: '장애',
      linkUrl: 'https://a.com/x',
      createdById: 'op',
      updatedById: 'op',
    }),
  })
  expect(writeAuditLog).toHaveBeenCalledWith(
    'op',
    'notice.create',
    'serviceNotice',
    'n1',
    expect.any(Object),
    prisma
  )
})
