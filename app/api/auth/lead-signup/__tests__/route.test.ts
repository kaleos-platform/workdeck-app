/** @jest-environment node */
import { NextRequest } from 'next/server'
import * as Sentry from '@sentry/nextjs'
import { POST } from '../route'
import { prisma } from '@/lib/prisma'
import { checkRateLimit } from '@/lib/hiring/applications'
import { ensureSignupUser, verifyLeadToken } from '@/lib/marketing/lead-signup'
import {
  createVerifiedAuthUser,
  deleteAuthUser,
  emailSignupState,
} from '@/lib/marketing/lead-auth-user'

jest.mock('@sentry/nextjs', () => ({
  withScope: (fn: (s: { setUser: jest.Mock }) => void) => fn({ setUser: jest.fn() }),
  captureMessage: jest.fn(),
}))
jest.mock('@/lib/prisma', () => ({
  prisma: {
    $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn({})),
    user: { findUnique: jest.fn() },
  },
}))
jest.mock('@/lib/hiring/applications', () => ({ checkRateLimit: jest.fn() }))
jest.mock('@/lib/marketing/lead-signup', () => ({
  ...jest.requireActual('@/lib/marketing/lead-signup'),
  verifyLeadToken: jest.fn(),
  ensureSignupUser: jest.fn(),
}))
jest.mock('@/lib/marketing/lead-auth-user', () => ({
  emailSignupState: jest.fn(),
  createVerifiedAuthUser: jest.fn(),
  deleteAuthUser: jest.fn(),
}))

const lead = {
  id: 'lead-1',
  email: ' Lead@Example.com ',
  status: 'NEW',
  utm: null,
  referrer: null,
  createdAt: new Date('2026-12-01'),
}
const call = (body: unknown = {}) =>
  POST(
    new NextRequest('https://app.test/api/auth/lead-signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: 'tok',
        password: 'Password1!',
        confirmPassword: 'Password1!',
        ...(body as object),
      }),
    })
  )
const code = async (res: Response) => (await res.json()).code

beforeEach(() => {
  jest.clearAllMocks()
  delete process.env.LEAD_INSTANT_SIGNUP
  jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.mocked(checkRateLimit).mockReturnValue(true)
  jest.mocked(verifyLeadToken).mockResolvedValue({ lead, version: 2, expired: false } as never)
  jest.mocked(emailSignupState).mockResolvedValue('NONE')
  jest.mocked(prisma.user.findUnique).mockResolvedValue(null)
  jest.mocked(createVerifiedAuthUser).mockResolvedValue({ ok: true, id: 'auth-1' })
  jest.mocked(ensureSignupUser).mockResolvedValue({ id: 'auth-1' })
  jest.mocked(deleteAuthUser).mockResolvedValue(true)
})
afterEach(() => jest.restoreAllMocks())

it('신규: 리드 이메일로만 인증 완료 사용자를 만들고 요청의 이메일은 무시한다', async () => {
  const res = await call({ email: 'attacker@example.com', name: '홍길동' })
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ ok: true })
  expect(createVerifiedAuthUser).toHaveBeenCalledWith(
    expect.objectContaining({ email: 'lead@example.com', password: 'Password1!' })
  )
  expect(emailSignupState).toHaveBeenCalledTimes(1)
  expect(emailSignupState).toHaveBeenCalledWith('lead@example.com')
  expect(ensureSignupUser).toHaveBeenCalledWith(
    expect.anything(),
    { id: 'auth-1', email: 'lead@example.com', name: '홍길동' },
    expect.objectContaining({ fallbackSource: expect.anything() })
  )
})
it('스위치 off 면 400 DISABLED 이고 토큰을 읽지 않는다', async () => {
  process.env.LEAD_INSTANT_SIGNUP = 'off'
  const res = await call()
  expect([res.status, await code(res)]).toEqual([400, 'DISABLED'])
  expect(verifyLeadToken).not.toHaveBeenCalled()
})
it('v1 토큰·무효 토큰은 INVALID, 만료는 EXPIRED, 사용자 생성 없음', async () => {
  jest.mocked(verifyLeadToken).mockResolvedValue({ lead, version: 1, expired: false } as never)
  expect(await code(await call())).toBe('INVALID')
  jest.mocked(verifyLeadToken).mockResolvedValue(null)
  expect(await code(await call())).toBe('INVALID')
  jest.mocked(verifyLeadToken).mockResolvedValue({ lead, version: 2, expired: true } as never)
  const res = await call()
  expect([res.status, await code(res)]).toEqual([400, 'EXPIRED'])
  expect(createVerifiedAuthUser).not.toHaveBeenCalled()
})
it('폐기된(revoked) 링크로는 가입할 수 없다', async () => {
  jest
    .mocked(verifyLeadToken)
    .mockResolvedValue({ lead, version: 2, expired: true, revoked: true } as never)
  const res = await call()
  expect([res.status, await code(res)]).toEqual([400, 'EXPIRED'])
  expect(createVerifiedAuthUser).not.toHaveBeenCalled()
})
it('토큰 검증이 예외를 던지면 500 FAILED 이고 사용자 생성 없음', async () => {
  jest.mocked(verifyLeadToken).mockRejectedValue(new Error('db'))
  const res = await call()
  expect([res.status, await code(res)]).toEqual([500, 'FAILED'])
  expect(createVerifiedAuthUser).not.toHaveBeenCalled()
})
it('가입 상태 조회 실패는 500 FAILED', async () => {
  jest.mocked(emailSignupState).mockRejectedValue(new Error('db'))
  const res = await call()
  expect([res.status, await code(res)]).toEqual([500, 'FAILED'])
  expect(createVerifiedAuthUser).not.toHaveBeenCalled()
})
it('이미 가입(Prisma User 또는 확인된 auth 사용자)이면 409 ALREADY_JOINED', async () => {
  jest.mocked(emailSignupState).mockResolvedValue('JOINED')
  const res = await call()
  expect([res.status, await code(res)]).toEqual([409, 'ALREADY_JOINED'])
  expect(createVerifiedAuthUser).not.toHaveBeenCalled()
})
it('미인증 기존 auth 사용자는 갱신하지 않고 NEEDS_EMAIL_CONFIRM', async () => {
  jest.mocked(emailSignupState).mockResolvedValue('UNCONFIRMED')
  const res = await call()
  expect([res.status, await code(res)]).toEqual([409, 'NEEDS_EMAIL_CONFIRM'])
  expect(createVerifiedAuthUser).not.toHaveBeenCalled()
})
it('동시 요청으로 email_exists 면 409 ALREADY_JOINED', async () => {
  jest.mocked(createVerifiedAuthUser).mockResolvedValue({ ok: false, code: 'EMAIL_EXISTS' })
  expect([(await call()).status]).toEqual([409])
})
it('서버측 비밀번호 검증: 짧거나 확인이 다르거나 이름이 1자면 400', async () => {
  for (const bad of [
    { password: 'short', confirmPassword: 'short' },
    { confirmPassword: 'different1!' },
    { name: '가' },
    { name: ' 가 ' },
    { password: '가'.repeat(25), confirmPassword: '가'.repeat(25) }, // 75바이트
    { password: 'a'.repeat(73), confirmPassword: 'a'.repeat(73) },
  ]) {
    const res = await call(bad)
    expect([res.status, await code(res)]).toEqual([400, 'INVALID_INPUT'])
  }
  expect(createVerifiedAuthUser).not.toHaveBeenCalled()
})
it('Supabase 약한 비밀번호 거부는 400 WEAK_PASSWORD', async () => {
  jest.mocked(createVerifiedAuthUser).mockResolvedValue({ ok: false, code: 'WEAK_PASSWORD' })
  const res = await call()
  expect([res.status, await code(res)]).toEqual([400, 'WEAK_PASSWORD'])
})
it('IP·리드별 레이트 리밋이면 429', async () => {
  jest.mocked(checkRateLimit).mockReturnValueOnce(false)
  expect((await call()).status).toBe(429)
  expect(verifyLeadToken).not.toHaveBeenCalled()
  jest.mocked(checkRateLimit).mockReturnValueOnce(true).mockReturnValueOnce(false)
  expect((await call()).status).toBe(429)
  expect(checkRateLimit).toHaveBeenLastCalledWith('lead-signup-lead:lead-1')
  expect(createVerifiedAuthUser).not.toHaveBeenCalled()
})
it('ensureSignupUser 실패 시 방금 만든 사용자만 보상 삭제한다', async () => {
  jest.mocked(ensureSignupUser).mockRejectedValue(new Error('db'))
  const res = await call()
  expect(res.status).toBe(500)
  expect(deleteAuthUser).toHaveBeenCalledWith('auth-1')
  expect(Sentry.captureMessage).not.toHaveBeenCalled()
})
it('ensureSignupUser 가 던져도 이미 커밋됐으면 삭제하지 않고 성공 처리한다', async () => {
  jest.mocked(ensureSignupUser).mockRejectedValue(new Error('commit ack lost'))
  jest.mocked(prisma.user.findUnique).mockResolvedValue({ id: 'auth-1' } as never)
  const res = await call()
  expect([res.status, await res.json()]).toEqual([200, { ok: true }])
  expect(prisma.user.findUnique).toHaveBeenCalledWith(
    expect.objectContaining({ where: { id: 'auth-1' } })
  )
  expect(deleteAuthUser).not.toHaveBeenCalled()
})
it('커밋 여부를 확인할 수 없으면 삭제하지 않고 Sentry 로 보고한다', async () => {
  jest.mocked(ensureSignupUser).mockRejectedValue(new Error('db'))
  jest.mocked(prisma.user.findUnique).mockRejectedValue(new Error('db down'))
  const res = await call()
  expect(res.status).toBe(500)
  expect(deleteAuthUser).not.toHaveBeenCalled()
  expect(Sentry.captureMessage).toHaveBeenCalledTimes(1)
})
it('보상 삭제도 실패하면 Sentry 로 보고하되 이메일·비밀번호·토큰은 싣지 않는다', async () => {
  jest.mocked(ensureSignupUser).mockRejectedValue(new Error('db'))
  jest.mocked(deleteAuthUser).mockResolvedValue(false)
  await call()
  expect(Sentry.captureMessage).toHaveBeenCalledTimes(1)
  const sent = JSON.stringify(jest.mocked(Sentry.captureMessage).mock.calls)
  for (const secret of ['Password1!', 'lead@example.com', 'tok']) expect(sent).not.toContain(secret)
})
it('어떤 경로에서도 비밀번호·토큰·이메일을 console 에 남기지 않는다', async () => {
  const spies = (['log', 'error', 'warn', 'info'] as const).map((m) =>
    jest.spyOn(console, m).mockImplementation(() => {})
  )
  jest.mocked(ensureSignupUser).mockRejectedValue(new Error('Password1! lead@example.com'))
  await call()
  jest.mocked(createVerifiedAuthUser).mockRejectedValue(new Error('x'))
  await call()
  expect(JSON.stringify(spies.flatMap((s) => s.mock.calls))).not.toMatch(
    /Password1|lead@example|tok/
  )
})
