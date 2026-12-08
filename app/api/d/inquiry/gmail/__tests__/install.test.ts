/** @jest-environment node */
import { NextRequest } from 'next/server'
import { POST } from '../install/route'

const ctx = { role: 'ADMIN' }
jest.mock('@/lib/api-helpers', () => ({
  ...jest.requireActual('@/lib/api-helpers'),
  resolveDeckContext: async () => ({ user: { id: 'u1' }, space: { id: 's1' }, role: ctx.role }),
}))
const clientForSpace = jest.fn()
jest.mock('@/lib/inquiry/gmail-client', () => ({
  gmailClientForSpace: (...a: unknown[]) => clientForSpace(...a),
}))
const aal2 = jest.fn()
jest.mock('@/lib/auth/mfa', () => ({ requireAal2: () => aal2() }))
jest.mock('@/lib/domain', () => ({
  getAppOrigin: () => 'https://app.test',
  buildAppUrl: (p: string) => `https://app.test${p}`,
}))

const req = (origin = 'https://app.test') =>
  new NextRequest('https://app.test/api/d/inquiry/gmail/install', {
    method: 'POST',
    headers: { origin },
  })

beforeEach(() => {
  ctx.role = 'ADMIN'
  aal2.mockResolvedValue(null)
  process.env.SLACK_SIGNING_SECRET = 's'
  clientForSpace.mockResolvedValue({ clientId: 'cid', clientSecret: 'csecret' })
})

it('정상 — 동의 주소(gmail.send·offline)와 일회용 nonce 쿠키', async () => {
  const res = (await POST(req()))!
  expect(res.status).toBe(200)
  const { url } = await res.json()
  const u = new URL(url)
  expect(u.searchParams.get('client_id')).toBe('cid')
  expect(u.searchParams.get('scope')).toContain('https://www.googleapis.com/auth/gmail.send')
  expect(u.searchParams.get('scope')).toContain(
    'https://www.googleapis.com/auth/gmail.settings.basic'
  )
  expect(u.searchParams.get('access_type')).toBe('offline')
  expect(u.searchParams.get('include_granted_scopes')).toBeNull()
  expect(u.searchParams.get('redirect_uri')).toBe('https://app.test/api/d/inquiry/gmail/callback')
  const cookie = res.cookies.get('inquiry_gmail_nonce')
  expect(cookie).toMatchObject({ httpOnly: true, path: '/api/d/inquiry/gmail' })
})

it('Space 클라이언트 없음 → 409, 다른 Origin → 403, MEMBER → 403, aal2 만료 → 응답 그대로', async () => {
  clientForSpace.mockResolvedValue(null)
  expect((await POST(req()))!.status).toBe(409)
  expect(clientForSpace).toHaveBeenCalledWith('s1')
  clientForSpace.mockResolvedValue({ clientId: 'cid', clientSecret: 'csecret' })
  expect((await POST(req('https://evil.test')))!.status).toBe(403)
  ctx.role = 'MEMBER'
  expect((await POST(req()))!.status).toBe(403)
  ctx.role = 'ADMIN'
  aal2.mockResolvedValue(new Response(null, { status: 403 }))
  expect((await POST(req()))!.status).toBe(403)
})
