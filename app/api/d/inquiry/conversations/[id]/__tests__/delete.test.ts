/** @jest-environment node */
import { NextRequest } from 'next/server'
import { DELETE } from '../route'

const role = { value: 'ADMIN' as 'MEMBER' | 'ADMIN' | 'OWNER' }
const resolve = jest.fn(async (..._a: unknown[]) => ({
  user: { id: 'u1' },
  space: { id: 's1' },
  role: role.value,
}))
jest.mock('@/lib/api-helpers', () => ({
  ...jest.requireActual('@/lib/api-helpers'),
  resolveDeckContext: (...a: unknown[]) => resolve(...a),
}))
const del = jest.fn()
jest.mock('@/lib/inquiry/retention', () => ({
  deleteConversationNow: (...a: unknown[]) => del(...a),
}))
jest.mock('@/lib/prisma', () => ({ prisma: {} }))

const call = async () =>
  (await DELETE(
    new NextRequest('http://localhost/api/d/inquiry/conversations/c1', { method: 'DELETE' }),
    {
      params: Promise.resolve({ id: 'c1' }),
    }
  ))!

beforeEach(() => {
  jest.clearAllMocks()
  role.value = 'ADMIN'
  del.mockResolvedValue({ ok: true, slackRemaining: 0 })
})

test('MEMBER 는 403, 삭제 없음', async () => {
  role.value = 'MEMBER'
  const res = await call()
  expect(res.status).toBe(403)
  expect(del).not.toHaveBeenCalled()
})

test('ADMIN — 현재 Space 로 삭제하고 남은 Slack 건수를 돌려준다', async () => {
  del.mockResolvedValue({ ok: true, slackRemaining: 2 })
  const res = await call()
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ ok: true, slackRemaining: 2 })
  expect(del).toHaveBeenCalledWith('s1', 'c1')
})

test('구독 쓰기 게이트를 걸지 않는다(write 옵션 없이 컨텍스트 확인 — 만료 Space 도 삭제 가능)', async () => {
  await call()
  expect(resolve.mock.calls[0]).toHaveLength(1)
})

test('다른 Space·없는 문의는 404, 발송 중은 409', async () => {
  del.mockResolvedValue({ ok: false, reason: 'not_found' })
  expect((await call()).status).toBe(404)
  del.mockResolvedValue({ ok: false, reason: 'sending' })
  expect((await call()).status).toBe(409)
  del.mockResolvedValue({ ok: false, reason: 'changed' })
  expect((await call()).status).toBe(409)
})
