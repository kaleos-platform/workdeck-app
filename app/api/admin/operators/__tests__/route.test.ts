/** @jest-environment node */
import { NextResponse } from 'next/server'
import { requireAdminPermission } from '@/lib/admin/auth'
import {
  addOperator,
  listOperators,
  revokeOperator,
  updateOperatorPermissions,
} from '@/lib/admin/operators'
import { GET, POST } from '../route'
import { DELETE, PATCH } from '../[id]/route'

jest.mock('server-only', () => ({}))
jest.mock('@/lib/admin/auth', () => ({ requireAdminPermission: jest.fn() }))
jest.mock('@/lib/admin/operators', () => ({
  listOperators: jest.fn(),
  addOperator: jest.fn(),
  updateOperatorPermissions: jest.fn(),
  revokeOperator: jest.fn(),
}))

const json = (body: unknown) =>
  new Request('http://x', { method: 'POST', body: JSON.stringify(body) })
const ctx = { params: Promise.resolve({ id: 't' }) }

beforeEach(() => {
  jest.clearAllMocks()
  ;(requireAdminPermission as jest.Mock).mockResolvedValue({ ok: true, user: { id: 'actor' } })
})

it('가드 실패 시 그 응답 그대로(404)', async () => {
  ;(requireAdminPermission as jest.Mock).mockResolvedValue({
    ok: false,
    response: NextResponse.json({ message: 'Not Found' }, { status: 404 }),
  })
  expect((await GET()).status).toBe(404)
  expect((await POST(json({}))).status).toBe(404)
  expect((await PATCH(json({}), ctx)).status).toBe(404)
  expect((await DELETE(json({}), ctx)).status).toBe(404)
  expect(addOperator).not.toHaveBeenCalled()
})

it('enum 밖 권한·잘못된 이메일 → 400', async () => {
  expect((await POST(json({ email: 'a@x.com', permissions: ['NOPE'] }))).status).toBe(400)
  expect((await POST(json({ email: 'bad', permissions: [] }))).status).toBe(400)
  expect((await PATCH(json({ permissions: ['NOPE'] }), ctx)).status).toBe(400)
})

it('권한 중복 제거 후 전달', async () => {
  ;(updateOperatorPermissions as jest.Mock).mockResolvedValue({ ok: true })
  await PATCH(json({ permissions: ['USERS', 'USERS'] }), ctx)
  expect(updateOperatorPermissions).toHaveBeenCalledWith('actor', 't', ['USERS'])
})

it.each([
  ['NOT_FOUND', 404],
  ['ESCALATION', 403],
  ['ALREADY_OPERATOR', 409],
  ['MFA_NOT_ENROLLED', 409],
  ['SELF_LOCKOUT', 409],
  ['LAST_OPERATORS_HOLDER', 409],
])('%s → %i', async (code, status) => {
  ;(revokeOperator as jest.Mock).mockResolvedValue({ ok: false, code, message: 'm' })
  const res = await DELETE(json({}), ctx)
  expect(res.status).toBe(status)
  expect(await res.json()).toEqual({ message: 'm', code })
})

it('성공 200, 목록', async () => {
  ;(addOperator as jest.Mock).mockResolvedValue({ ok: true })
  ;(listOperators as jest.Mock).mockResolvedValue([])
  expect((await POST(json({ email: 'a@x.com', permissions: ['USERS'] }))).status).toBe(200)
  expect(await (await GET()).json()).toEqual({ operators: [] })
})
