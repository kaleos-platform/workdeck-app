/** @jest-environment node */
import { NextRequest } from 'next/server'
import { POST } from '../route'

const ctx = { role: 'ADMIN' }
jest.mock('@/lib/api-helpers', () => ({
  ...jest.requireActual('@/lib/api-helpers'),
  resolveDeckContext: async () => ({ user: { id: 'u1' }, space: { id: 's1' }, role: ctx.role }),
}))
const recover = jest.fn()
jest.mock('@/lib/inquiry/conversation-ops', () => ({
  recoverUnknownSend: (...a: unknown[]) => recover(...a),
}))

const post = (body: unknown) =>
  POST(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }), {
    params: Promise.resolve({ id: 'c1' }),
  })

beforeEach(() => {
  jest.clearAllMocks()
  ctx.role = 'ADMIN'
  recover.mockResolvedValue({ ok: true })
})

it('OWNER·ADMIN 만 — MEMBER 는 403', async () => {
  ctx.role = 'MEMBER'
  expect((await post({ resolution: 'MARK_SENT', actionId: 'a1' }))!.status).toBe(403)
  expect(recover).not.toHaveBeenCalled()
})

it('정상 — 화면이 본 actionId 를 그대로 넘긴다', async () => {
  const res = await post({ resolution: 'RELEASE', actionId: 'a1' })
  expect(res!.status).toBe(200)
  expect(recover).toHaveBeenCalledWith('s1', 'c1', 'u1', { resolution: 'RELEASE', actionId: 'a1' })
})

it('잘못된 본문 400, 거부 결과는 그 상태 코드로', async () => {
  expect((await post({ resolution: 'X', actionId: 'a1' }))!.status).toBe(400)
  expect((await post({ resolution: 'MARK_SENT' }))!.status).toBe(400)
  recover.mockResolvedValue({ ok: false, status: 409, message: '바뀜' })
  expect((await post({ resolution: 'MARK_SENT', actionId: 'a1' }))!.status).toBe(409)
})
