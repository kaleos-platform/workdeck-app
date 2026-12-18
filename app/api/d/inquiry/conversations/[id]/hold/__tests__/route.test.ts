/** @jest-environment node */
import { NextRequest } from 'next/server'
import { POST } from '../route'

jest.mock('@/lib/api-helpers', () => ({
  ...jest.requireActual('@/lib/api-helpers'),
  resolveDeckContext: async () => ({ user: { id: 'u1' }, space: { id: 's1' }, role: 'MEMBER' }),
}))
const hold = jest.fn()
jest.mock('@/lib/inquiry/conversation-ops', () => ({
  holdConversation: (...a: unknown[]) => hold(...a),
}))

const post = (body: unknown) =>
  POST(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }), {
    params: Promise.resolve({ id: 'c1' }),
  })

beforeEach(() => {
  jest.clearAllMocks()
  hold.mockResolvedValue({ ok: true })
})

it('정상 — 공백을 다듬은 이유를 넘기고 200', async () => {
  const res = await post({ reason: '  결제 확인 대기  ' })
  expect(res!.status).toBe(200)
  expect(await res!.json()).toEqual({ ok: true })
  expect(hold).toHaveBeenCalledWith('s1', 'c1', 'u1', '결제 확인 대기')
})

it('빈 이유·공백뿐·201자·본문 없음은 400, 호출 없음', async () => {
  for (const body of [{ reason: '' }, { reason: '   ' }, { reason: 'a'.repeat(201) }, null]) {
    expect((await post(body))!.status).toBe(400)
  }
  expect((await post({ reason: 'a'.repeat(200) }))!.status).toBe(200)
  expect(hold).toHaveBeenCalledTimes(1)
})

it('불가 상태는 409 와 메시지', async () => {
  hold.mockResolvedValue({ ok: false, status: 409, message: '보류할 수 없는 상태입니다' })
  const res = await post({ reason: '이유' })
  expect(res!.status).toBe(409)
  expect(JSON.stringify(await res!.json())).toContain('보류할 수 없는 상태입니다')
})
