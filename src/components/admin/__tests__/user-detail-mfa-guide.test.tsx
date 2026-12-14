import { render, screen } from '@testing-library/react'
import { UserDetail } from '../user-detail'

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }) }))
jest.mock('@/lib/auth/mfa-client', () => ({ fetchWithMfa: jest.fn() }))

function mockUser(over: Record<string, unknown>) {
  global.fetch = jest.fn().mockResolvedValue({
    status: 200,
    ok: true,
    json: async () => ({
      user: {
        id: 'u1',
        email: 'a@b.co',
        name: null,
        avatarUrl: null,
        createdAt: '2026-01-01T00:00:00Z',
        isOperator: false,
        mfaRequired: false,
        totpEnrolled: false,
        spaceMemberships: [],
        ...over,
      },
      auth: { bannedUntil: null, lastSignInAt: null },
    }),
  }) as jest.Mock
}

const GUIDE = /인증 앱을 등록해야 적용됩니다/

test('2단계 인증이 켜졌는데 인증 앱 미등록이면 /auth/mfa 등록 안내를 보여 준다', async () => {
  mockUser({ mfaRequired: true, totpEnrolled: false })
  render(<UserDetail userId="u1" />)
  expect(await screen.findByText(GUIDE)).toBeInTheDocument()
  expect(screen.getByRole('link', { name: /\/auth\/mfa$/ })).toHaveAttribute(
    'href',
    expect.stringMatching(/\/auth\/mfa$/)
  )
})

test.each([
  ['꺼져 있으면', { mfaRequired: false, totpEnrolled: false }],
  ['이미 등록했으면', { mfaRequired: true, totpEnrolled: true }],
  ['등록 여부 조회 실패(null)면', { mfaRequired: true, totpEnrolled: null }],
])('%s 안내 없음', async (_, over) => {
  mockUser(over)
  render(<UserDetail userId="u1" />)
  await screen.findByLabelText('2단계 인증 필수')
  expect(screen.queryByText(GUIDE)).not.toBeInTheDocument()
})

test('위험 구역 계정 정지 스위치에 접근 가능한 이름이 있다', async () => {
  mockUser({})
  render(<UserDetail userId="u1" />)
  expect(await screen.findByRole('switch', { name: '계정 정지' })).toBeInTheDocument()
})

test.each([
  ['등록한 일반 사용자는 초기화 버튼이 보인다', { totpEnrolled: true }, true],
  ['미등록이면 안 보인다', { totpEnrolled: false }, false],
  ['운영자는 안 보인다', { totpEnrolled: true, isOperator: true }, false],
])('%s', async (_, over, visible) => {
  mockUser(over)
  render(<UserDetail userId="u1" />)
  await screen.findByLabelText('2단계 인증 필수')
  const btn = screen.queryByRole('button', { name: '인증 앱 초기화' })
  expect(!!btn).toBe(visible)
})
