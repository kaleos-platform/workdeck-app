/** @jest-environment node */
import { NextRequest } from 'next/server'
import { POST } from '../route'

jest.mock('@/lib/api-helpers', () => ({
  ...jest.requireActual('@/lib/api-helpers'),
  resolveDeckContext: async () => ({ user: { id: 'u1' }, space: { id: 's1' }, role: 'MEMBER' }),
}))
const unhold = jest.fn()
jest.mock('@/lib/inquiry/conversation-ops', () => ({
  unholdConversation: (...a: unknown[]) => unhold(...a),
}))

const post = () =>
  POST(new NextRequest('http://localhost/x', { method: 'POST' }), {
    params: Promise.resolve({ id: 'c1' }),
  })

beforeEach(() => {
  jest.clearAllMocks()
  unhold.mockResolvedValue({ ok: true })
})

it('정상 — 200', async () => {
  const res = await post()
  expect(res!.status).toBe(200)
  expect(await res!.json()).toEqual({ ok: true })
  expect(unhold).toHaveBeenCalledWith('s1', 'c1')
})

it('보류 중이 아니면 409 와 메시지', async () => {
  unhold.mockResolvedValue({ ok: false, status: 409, message: '보류 중인 문의가 아닙니다' })
  const res = await post()
  expect(res!.status).toBe(409)
  expect(JSON.stringify(await res!.json())).toContain('보류 중인 문의가 아닙니다')
})
