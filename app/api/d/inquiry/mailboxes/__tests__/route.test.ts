/** @jest-environment node */
import { NextRequest } from 'next/server'

const ctx = { role: 'ADMIN' }
jest.mock('@/lib/api-helpers', () => ({
  ...jest.requireActual('@/lib/api-helpers'),
  resolveDeckContext: async () => ({ user: { id: 'u1' }, space: { id: 's1' }, role: ctx.role }),
}))
const order: string[] = []
const tx = {
  $queryRaw: jest.fn(async (_s: unknown, key: string) => {
    order.push(`lock:${key}`)
  }),
  inquiryMailbox: {
    findFirst: jest.fn(),
    deleteMany: jest.fn(async () => {
      order.push('delete')
      return { count: 1 }
    }),
    count: jest.fn(async () => 0),
  },
}
const p = {
  inquiryMailbox: { findMany: jest.fn() },
  $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
}
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return p
  },
}))
jest.mock('@/lib/del/encryption', () => ({ decryptPii: () => 'rt' }))
const revoke = jest.fn().mockImplementation(async () => {
  order.push('revoke')
})
jest.mock('@/lib/inquiry/gmail-oauth', () => ({ revokeGoogleToken: (t: string) => revoke(t) }))

import { GET } from '../route'
import { DELETE } from '../[id]/route'

beforeEach(() => {
  jest.clearAllMocks()
  order.length = 0
  ctx.role = 'ADMIN'
  tx.inquiryMailbox.findFirst.mockResolvedValue({ refreshTokenEnc: 'e', refreshTokenIv: 'i' })
})
const del = () =>
  DELETE(new NextRequest('http://localhost/x', { method: 'DELETE' }), {
    params: Promise.resolve({ id: 'mb1' }),
  })

it('목록 — 토큰 컬럼은 select 하지 않는다', async () => {
  p.inquiryMailbox.findMany.mockResolvedValue([])
  await GET()
  const select = p.inquiryMailbox.findMany.mock.calls[0][0].select
  expect(Object.keys(select).sort()).toEqual([
    'emailAddress',
    'id',
    'lastError',
    'status',
    'updatedAt',
  ])
  expect(p.inquiryMailbox.findMany.mock.calls[0][0].where).toEqual({ spaceId: 's1' })
})

it('MEMBER 는 목록·삭제 모두 403', async () => {
  ctx.role = 'MEMBER'
  expect((await GET())!.status).toBe(403)
  expect((await del())!.status).toBe(403)
  expect(p.$transaction).not.toHaveBeenCalled()
})

it('삭제 — exclusive 락 안에서 삭제하고, Google 폐기는 삭제 뒤에 시도', async () => {
  const res = await del()
  expect(res!.status).toBe(200)
  expect(order).toEqual(['lock:inquiry-mailbox:mb1', 'delete', 'revoke'])
  expect(tx.inquiryMailbox.deleteMany).toHaveBeenCalledWith({ where: { id: 'mb1', spaceId: 's1' } })
})

it('같은 주소를 다른 Space 가 연결 중이면 Google 폐기를 하지 않는다', async () => {
  tx.inquiryMailbox.count.mockResolvedValueOnce(1)
  expect((await del())!.status).toBe(200)
  expect(revoke).not.toHaveBeenCalled()
})

it('폐기가 실패해도 삭제는 성공', async () => {
  revoke.mockRejectedValueOnce(new Error('net'))
  expect((await del())!.status).toBe(200)
})

it('없는(다른 Space) 메일함은 404·폐기 없음', async () => {
  tx.inquiryMailbox.findFirst.mockResolvedValue(null)
  expect((await del())!.status).toBe(404)
  expect(revoke).not.toHaveBeenCalled()
})
