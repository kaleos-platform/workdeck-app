/** @jest-environment node */
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { resolveSpaceContext } from '@/lib/api-helpers'
import { registerBillingMethod } from '@/lib/billing/subscription-service'
import { TossBillingError } from '@/lib/billing/providers/toss'
import { CARD_FAIL_IDENTITY } from '@/lib/billing/card-fail-message'
import { GET } from '../route'

jest.mock('@/lib/prisma', () => ({
  prisma: { spaceSubscription: { findUnique: jest.fn() } },
}))
jest.mock('@/lib/api-helpers', () => ({
  ...jest.requireActual('@/lib/api-helpers'),
  resolveSpaceContext: jest.fn(),
}))
jest.mock('@/lib/billing/subscription-service', () => ({
  ...jest.requireActual('@/lib/billing/subscription-service'),
  registerBillingMethod: jest.fn(),
}))

const URL_BASE =
  'https://app.workdeck.test/api/billing/toss/callback?authKey=a&customerKey=ck&returnTo=%2Fmy-deck%3Fsubscribe%3Drecruiting'

let warn: jest.SpyInstance
beforeEach(() => {
  jest.mocked(resolveSpaceContext).mockResolvedValue({
    space: { id: 's1' },
    role: 'OWNER',
  } as never)
  jest.mocked(prisma.spaceSubscription.findUnique).mockResolvedValue({ customerKey: 'ck' } as never)
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => warn.mockRestore())

it('빌링키 발급 단계의 본인 확인 실패는 사유를 안내하고 기록한다', async () => {
  jest
    .mocked(registerBillingMethod)
    .mockRejectedValue(
      new TossBillingError(
        'INVALID_CARD_IDENTITY',
        '입력하신 주민번호/사업자번호가 카드 소유주 정보와 일치하지 않습니다.'
      )
    )
  const res = await GET(new NextRequest(URL_BASE))
  const url = new URL(res.headers.get('location')!)
  expect(url.pathname).toBe('/my-deck')
  expect(url.searchParams.get('subscribe')).toBe('recruiting')
  expect(url.searchParams.get('error')).toBe(CARD_FAIL_IDENTITY)
  expect(warn).toHaveBeenCalledWith('[billing] card registration failed', {
    stage: 'issue',
    spaceId: 's1',
    code: 'INVALID_CARD_IDENTITY',
    message: '입력하신 주민번호/사업자번호가 카드 소유주 정보와 일치하지 않습니다.',
  })
})

it('성공하면 cardRegistered=1', async () => {
  jest.mocked(registerBillingMethod).mockResolvedValue({ cardSummary: null })
  const res = await GET(new NextRequest(URL_BASE))
  const url = new URL(res.headers.get('location')!)
  expect(url.searchParams.get('cardRegistered')).toBe('1')
  expect(warn).not.toHaveBeenCalled()
})
