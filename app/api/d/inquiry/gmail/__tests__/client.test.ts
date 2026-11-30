/** @jest-environment node */
import { NextRequest } from 'next/server'
import { PUT } from '../client/route'

const ctx = { role: 'ADMIN' }
jest.mock('@/lib/api-helpers', () => ({
  ...jest.requireActual('@/lib/api-helpers'),
  resolveDeckContext: async () => ({ user: { id: 'u1' }, space: { id: 's1' }, role: ctx.role }),
}))
const aal2 = jest.fn()
jest.mock('@/lib/auth/mfa', () => ({ requireAal2: () => aal2() }))
jest.mock('@/lib/domain', () => ({ getAppOrigin: () => 'https://app.test' }))
const save = jest.fn()
jest.mock('@/lib/inquiry/gmail-client', () => ({
  saveGmailClient: (...a: unknown[]) => save(...a),
}))

const CID = '1234-abc.apps.googleusercontent.com'
const put = (body: unknown, origin = 'https://app.test') =>
  new NextRequest('https://app.test/api/d/inquiry/gmail/client', {
    method: 'PUT',
    headers: { origin },
    body: JSON.stringify(body),
  })

beforeEach(() => {
  jest.clearAllMocks()
  ctx.role = 'ADMIN'
  aal2.mockResolvedValue(null)
  save.mockResolvedValue({ ok: true, clientIdChanged: true, reauthMailboxes: 1 })
})

it('정상 — 코어 호출, 응답에 secret·암호문 없음', async () => {
  const res = (await PUT(put({ clientId: CID, clientSecret: 'GOCSPX-secret-value' })))!
  expect(res.status).toBe(200)
  expect(save).toHaveBeenCalledWith('s1', { clientId: CID, clientSecret: 'GOCSPX-secret-value' })
  const text = JSON.stringify(await res.json())
  expect(text).toContain(CID)
  expect(text).not.toContain('GOCSPX')
})

it('secret 생략은 undefined 로 전달', async () => {
  await PUT(put({ clientId: CID, clientSecret: '' }))
  expect(save).toHaveBeenCalledWith('s1', { clientId: CID, clientSecret: undefined })
})

it('다른 Origin 403, MEMBER 403, aal2 만료는 응답 그대로 — 모두 저장 없음', async () => {
  expect((await PUT(put({ clientId: CID }, 'https://evil.test')))!.status).toBe(403)
  ctx.role = 'MEMBER'
  expect((await PUT(put({ clientId: CID })))!.status).toBe(403)
  ctx.role = 'ADMIN'
  aal2.mockResolvedValue(new Response(null, { status: 403 }))
  expect((await PUT(put({ clientId: CID })))!.status).toBe(403)
  expect(save).not.toHaveBeenCalled()
})

it('코어 거부(형식·secret 필요)는 400 사람 문구', async () => {
  save.mockResolvedValue({ ok: false, reason: 'secret_required' })
  const res = (await PUT(put({ clientId: CID })))!
  expect(res.status).toBe(400)
  expect(JSON.stringify(await res.json())).toContain('Client secret')
})

it('깨진 본문·clientId 누락은 400', async () => {
  expect((await PUT(put({})))!.status).toBe(400)
  expect(save).not.toHaveBeenCalled()
})
