/** @jest-environment node */
import { NextRequest } from 'next/server'
import { resolveSpaceContext } from '@/lib/api-helpers'
import { CARD_FAIL_CANCELED, CARD_FAIL_IDENTITY } from '@/lib/billing/card-fail-message'
import { GET } from '../route'

jest.mock('@/lib/api-helpers', () => ({ resolveSpaceContext: jest.fn() }))

const BASE = 'https://app.workdeck.test/api/billing/toss/fail'

async function call(query: Record<string, string>) {
  const res = await GET(new NextRequest(`${BASE}?${new URLSearchParams(query)}`))
  return new URL(res.headers.get('location')!)
}

let warn: jest.SpyInstance
beforeEach(() => {
  jest.mocked(resolveSpaceContext).mockResolvedValue({
    space: { id: 's1' },
    role: 'OWNER',
  } as never)
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => warn.mockRestore())

it('사용자 취소 → returnTo 로 취소 안내, 기존 쿼리 보존, spaceId·code 기록', async () => {
  const url = await call({
    code: 'PAY_PROCESS_CANCELED',
    message: '사용자에 의해 결제가 취소되었습니다.',
    returnTo: '/settings/billing?subscribe=recruiting&space=s1',
  })
  expect(url.origin).toBe('https://app.workdeck.test')
  expect(url.pathname).toBe('/settings/billing')
  expect(url.searchParams.get('subscribe')).toBe('recruiting')
  expect(url.searchParams.get('space')).toBe('s1')
  expect(url.searchParams.get('error')).toBe(CARD_FAIL_CANCELED)
  expect(warn).toHaveBeenCalledWith('[billing] card registration failed', {
    stage: 'failUrl',
    spaceId: 's1',
    code: 'PAY_PROCESS_CANCELED',
    message: '사용자에 의해 결제가 취소되었습니다.',
  })
})

it('사업자번호 오류(실사례) → 생년월일·사업자번호 안내', async () => {
  const url = await call({
    code: 'REJECT_CARD_COMPANY',
    message: '주민번호 또는 사업자번호 오류',
    returnTo: '/my-deck?subscribe=recruiting',
  })
  expect(url.pathname).toBe('/my-deck')
  expect(url.searchParams.get('error')).toBe(CARD_FAIL_IDENTITY)
})

it.each([
  'https://evil.com',
  '//evil.com',
  '/\\evil.com',
  '/\t/evil.com',
  '/..//evil.com',
  'javascript:alert(1)',
])('외부 returnTo(%s)는 결제 관리로 떨어진다', async (returnTo) => {
  const url = await call({ code: 'PAY_PROCESS_ABORTED', returnTo })
  expect(url.origin).toBe('https://app.workdeck.test')
  expect(url.pathname).toBe('/settings/payments')
})

it('returnTo 가 없으면 결제 관리로', async () => {
  const url = await call({ code: 'PAY_PROCESS_ABORTED', message: '결제 진행 중 승인에 실패' })
  expect(url.pathname).toBe('/settings/payments')
  expect(url.searchParams.get('error')).toBe('결제 진행 중 승인에 실패')
})

it('조작된 쿼리의 민감값·비정상 코드는 로그·화면에 남지 않는다', async () => {
  const url = await call({
    code: '<script>alert(1)</script>',
    message: '카드 1234 5678 9012 3456 / 123-45-67890 / me@example.com',
  })
  const logged = warn.mock.calls[0][1]
  expect(logged.code).toBe('UNKNOWN')
  expect(JSON.stringify(logged)).not.toMatch(/\d{4}|example\.com/)
  expect(url.searchParams.get('error')).toBe('카드 *** / *** / ***')
})

it('세션이 없어도 안내를 붙여 돌려보내고 spaceId 없이 기록', async () => {
  jest.mocked(resolveSpaceContext).mockResolvedValue({ error: new Response() } as never)
  const url = await call({ code: 'PAY_PROCESS_CANCELED', returnTo: '/settings/payments' })
  expect(url.searchParams.get('error')).toBe(CARD_FAIL_CANCELED)
  expect(warn.mock.calls[0][1].spaceId).toBeNull()
})
