/** @jest-environment node */
import { NextRequest } from 'next/server'
import { GET } from '../callback/route'

const complete = jest.fn()
jest.mock('@/lib/inquiry/gmail-oauth', () => ({
  GMAIL_COOKIE_PATH: '/api/d/inquiry/gmail',
  GMAIL_NONCE_COOKIE: 'gmail_nonce',
  completeGmailConnect: (...a: unknown[]) => complete(...a),
}))
jest.mock('@/lib/domain', () => ({
  buildAppUrl: (p: string) => `https://app.test${p}`,
}))

const req = () => new NextRequest('https://app.test/api/d/inquiry/gmail/callback?code=c&state=s')

it('결과를 외부 서비스 연결 화면의 Gmail 팝업으로 돌려보내고 nonce 쿠키를 지운다', async () => {
  complete.mockResolvedValue({ outcome: 'connected' })
  const res = await GET(req())
  expect(res.headers.get('location')).toBe(
    'https://app.test/settings/integrations?open=gmail&gmail=connected'
  )
  expect(res.cookies.get('gmail_nonce')?.value).toBe('')
})

it('예상 밖 예외는 error 결과로 같은 화면에 돌려보낸다', async () => {
  complete.mockRejectedValue(new Error('boom'))
  const res = await GET(req())
  expect(res.headers.get('location')).toBe(
    'https://app.test/settings/integrations?open=gmail&gmail=error'
  )
})
