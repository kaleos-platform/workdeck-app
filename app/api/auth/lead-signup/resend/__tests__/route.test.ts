/** @jest-environment node */
import { NextRequest } from 'next/server'
import { POST } from '../route'
import { checkRateLimit } from '@/lib/hiring/applications'
import { verifyLeadToken } from '@/lib/marketing/lead-signup'
import { sendLeadInvite } from '@/lib/marketing/lead-invite-send'

jest.mock('@/lib/hiring/applications', () => ({ checkRateLimit: jest.fn() }))
jest.mock('@/lib/marketing/lead-signup', () => ({ verifyLeadToken: jest.fn() }))
jest.mock('@/lib/marketing/lead-invite-send', () => ({ sendLeadInvite: jest.fn() }))

const lead = { id: 'lead-1', email: 'lead@example.com' }
const call = (body: unknown = { token: 'tok' }) =>
  POST(
    new NextRequest('https://app.test/api/auth/lead-signup/resend', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  )
beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'info').mockImplementation(() => {})
  jest.mocked(checkRateLimit).mockReturnValue(true)
  jest.mocked(sendLeadInvite).mockResolvedValue({ kind: 'sent' })
  jest.mocked(verifyLeadToken).mockResolvedValue({ lead, version: 2, expired: true } as never)
})

it('만료된 v2 토큰만 본인 요청으로 재발송하고, 주소는 요청에서 받지 않는다', async () => {
  const res = await call({ token: 'tok', email: 'attacker@example.com' })
  expect(await res.json()).toEqual({ ok: true })
  expect(sendLeadInvite).toHaveBeenCalledWith({ leadId: 'lead-1', message: '' })
})
it('폐기된(revoked) 링크도 재발송하고 결과 종류만 로그에 남긴다', async () => {
  const info = jest.spyOn(console, 'info').mockImplementation(() => {})
  jest
    .mocked(verifyLeadToken)
    .mockResolvedValue({ lead, version: 2, expired: true, revoked: true } as never)
  jest.mocked(sendLeadInvite).mockResolvedValue({ kind: 'alreadySent' })
  await call({ token: 'secret-token' })
  expect(sendLeadInvite).toHaveBeenCalledWith({ leadId: 'lead-1', message: '' })
  expect(info).toHaveBeenCalledWith('[lead-signup-resend]', {
    leadId: 'lead-1',
    result: 'alreadySent',
  })
  expect(JSON.stringify(info.mock.calls)).not.toMatch(/lead@example|secret-token/)
  info.mockRestore()
})
it('미만료·v1·무효·본문 오류는 발송하지 않고 같은 응답이다', async () => {
  jest.mocked(verifyLeadToken).mockResolvedValue({ lead, version: 2, expired: false } as never)
  expect(await (await call()).json()).toEqual({ ok: true })
  jest.mocked(verifyLeadToken).mockResolvedValue({ lead, version: 1, expired: false } as never)
  expect(await (await call()).json()).toEqual({ ok: true })
  jest.mocked(verifyLeadToken).mockResolvedValue(null)
  expect(await (await call()).json()).toEqual({ ok: true })
  expect(await (await call({})).json()).toEqual({ ok: true })
  expect(sendLeadInvite).not.toHaveBeenCalled()
})
it('발송이 실패해도 응답은 ok 이고 레이트 리밋이면 429 로 발송하지 않는다', async () => {
  jest.mocked(sendLeadInvite).mockRejectedValue(new Error('x'))
  expect((await call()).status).toBe(200)
  jest.mocked(checkRateLimit).mockReturnValue(false)
  expect((await call()).status).toBe(429)
  expect(sendLeadInvite).toHaveBeenCalledTimes(1)
})
