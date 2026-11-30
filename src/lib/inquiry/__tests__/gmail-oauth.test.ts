/** @jest-environment node */
// Gmail OAuth 콜백 — 음성 경로는 모두 저장 거부(upsert 미호출), 정상 경로만 암호화 저장.
const getUserMock = jest.fn()
jest.mock('@/hooks/use-user', () => ({ getUser: () => getUserMock() }))
const adminMock = jest.fn()
jest.mock('@/lib/agent/identity/space-admin', () => ({
  requireSpaceAdmin: (...a: unknown[]) => adminMock(...a),
}))
const aal2Mock = jest.fn()
jest.mock('@/lib/auth/mfa', () => ({ requireAal2: () => aal2Mock() }))
const upsert = jest.fn()
jest.mock('@/lib/prisma', () => ({
  prisma: { inquiryMailbox: { upsert: (a: unknown) => upsert(a) } },
}))
jest.mock('@/lib/del/encryption', () => ({
  encryptPii: (v: string) => ({ encrypted: `enc(${v})`, iv: 'iv' }),
}))
const exchangeMock = jest.fn()
const httpMock = jest.fn()
jest.mock('@/lib/agent/integrations/google-marketing', () => ({
  exchangeGoogleCode: (...a: unknown[]) => exchangeMock(...a),
  oauthHttp: (...a: unknown[]) => httpMock(...a),
  googleAuthorizeUrl: jest.fn(),
}))

import { createOAuthState } from '@/lib/integrations/oauth-state'
import { GMAIL_SEND_SCOPE, GMAIL_STATE_PURPOSE, completeGmailConnect } from '../gmail-oauth'

const issue = (over: Partial<{ spaceId: string; userId: string; clientId: string }> = {}) =>
  createOAuthState(GMAIL_STATE_PURPOSE, {
    spaceId: 'sp1',
    userId: 'u1',
    clientId: 'cid',
    ...over,
  })!

const run = (
  created: { state: string; nonce: string },
  over: Partial<Parameters<typeof completeGmailConnect>[0]> = {}
) =>
  completeGmailConnect({
    stateParam: created.state,
    nonceCookie: created.nonce,
    code: 'code',
    errorParam: null,
    ...over,
  })

const userinfo = (b: unknown) => httpMock.mockResolvedValue({ ok: true, json: async () => b })

beforeEach(() => {
  jest.clearAllMocks()
  process.env.SLACK_SIGNING_SECRET = 'test-secret'
  process.env.GOOGLE_GMAIL_CLIENT_ID = 'cid'
  process.env.GOOGLE_GMAIL_CLIENT_SECRET = 'csecret'
  getUserMock.mockResolvedValue({ id: 'u1' })
  adminMock.mockResolvedValue({ userId: 'u1', role: 'ADMIN' })
  aal2Mock.mockResolvedValue(null)
  exchangeMock.mockResolvedValue({
    accessToken: 'at',
    refreshToken: 'rt-secret',
    scopes: ['openid', 'email', GMAIL_SEND_SCOPE],
  })
  userinfo({ email: 'CS@MeaningLab.kr', email_verified: true })
  upsert.mockResolvedValue({})
})

it('정상 — 검증된 주소(소문자)로 refresh token 을 암호화해 upsert, 재연결은 ACTIVE 복구', async () => {
  const r = await run(issue())
  expect(r).toEqual({ outcome: 'connected', spaceId: 'sp1' })
  const arg = upsert.mock.calls[0][0]
  expect(arg.where).toEqual({
    spaceId_emailAddress: { spaceId: 'sp1', emailAddress: 'cs@meaninglab.kr' },
  })
  expect(arg.create).toMatchObject({ refreshTokenEnc: 'enc(rt-secret)', connectedByUserId: 'u1' })
  expect(arg.update).toMatchObject({ status: 'ACTIVE', lastError: null })
  expect(JSON.stringify(arg)).not.toContain('"rt-secret"')
})

describe('거부 — 저장 없음', () => {
  const expectDenied = async (p: Promise<{ outcome: string }>, outcome: string) => {
    expect((await p).outcome).toBe(outcome)
    expect(upsert).not.toHaveBeenCalled()
  }

  it('서명이 무효·누락된 state', async () => {
    const c = issue()
    await expectDenied(run(c, { stateParam: `${c.state}x` }), 'expired')
    await expectDenied(run(c, { stateParam: null }), 'expired')
  })

  it('다른 용도(purpose)로 서명된 state', async () => {
    const other = createOAuthState('google-marketing', {
      spaceId: 'sp1',
      userId: 'u1',
      clientId: 'cid',
    })!
    await expectDenied(run(other), 'expired')
  })

  it('다른 사용자가 연 콜백', async () => {
    getUserMock.mockResolvedValue({ id: 'u2' })
    await expectDenied(run(issue()), 'forbidden')
    getUserMock.mockResolvedValue(null)
    await expectDenied(run(issue()), 'forbidden')
  })

  it('nonce 불일치·쿠키 없음(재사용 포함)', async () => {
    const c = issue()
    await expectDenied(run(c, { nonceCookie: 'other-nonce' }), 'expired')
    await expectDenied(run(c, { nonceCookie: undefined }), 'expired')
  })

  it('만료된 state', async () => {
    const c = issue()
    jest.useFakeTimers().setSystemTime(Date.now() + 11 * 60 * 1000)
    try {
      await expectDenied(run(c), 'expired')
    } finally {
      jest.useRealTimers()
    }
  })

  it('콜백 시점 ADMIN 아님', async () => {
    adminMock.mockResolvedValue({ error: {} })
    await expectDenied(run(issue()), 'forbidden')
    expect(exchangeMock).not.toHaveBeenCalled()
  })

  it('콜백 시점 aal2 만료', async () => {
    aal2Mock.mockResolvedValue({ status: 403 })
    await expectDenied(run(issue()), 'mfa_required')
  })

  it('env 클라이언트가 바뀜·미설정', async () => {
    const c = issue({ clientId: 'old-client' })
    await expectDenied(run(c), 'error')
    delete process.env.GOOGLE_GMAIL_CLIENT_SECRET
    await expectDenied(run(issue()), 'error')
    expect(exchangeMock).not.toHaveBeenCalled()
  })

  it('사용자가 동의를 거절(error 파라미터)·code 없음', async () => {
    await expectDenied(run(issue(), { errorParam: 'access_denied' }), 'denied')
    await expectDenied(run(issue(), { code: null }), 'error')
  })

  it('토큰 교환 실패', async () => {
    exchangeMock.mockRejectedValue(new Error('x'))
    await expectDenied(run(issue()), 'error')
  })

  it('refresh token 없음', async () => {
    exchangeMock.mockResolvedValue({ accessToken: 'at', scopes: ['openid', GMAIL_SEND_SCOPE] })
    await expectDenied(run(issue()), 'error')
  })

  it('gmail.send 미부여', async () => {
    exchangeMock.mockResolvedValue({
      accessToken: 'at',
      refreshToken: 'rt',
      scopes: ['openid', 'email'],
    })
    await expectDenied(run(issue()), 'scope_missing')
  })

  it('email_verified false·이메일 없음·userinfo 실패', async () => {
    userinfo({ email: 'a@b.com', email_verified: false })
    await expectDenied(run(issue()), 'error')
    userinfo({ email_verified: true })
    await expectDenied(run(issue()), 'error')
    httpMock.mockResolvedValue({ ok: false, json: async () => ({}) })
    await expectDenied(run(issue()), 'error')
  })
})
