import { act, fireEvent, render, screen } from '@testing-library/react'
import { AccountSettings } from '../account-settings'

const auth = {
  updateUser: jest.fn(),
  mfa: {
    listFactors: jest.fn(),
    unenroll: jest.fn(),
    enroll: jest.fn(),
    challengeAndVerify: jest.fn(),
  },
}
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }) }))
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))
// 브라우저 Supabase 클라이언트는 싱글턴이다 — 매번 새 객체면 MfaSection 의 effect 가 반복 실행된다
const client = { auth }
jest.mock('@/lib/supabase/client', () => ({ createClient: () => client }))
jest.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { email: 'a@b.c' } }) }))

const hang = () => new Promise(() => {})
const { toast } = jest.requireMock('sonner')

beforeEach(() => {
  jest.clearAllMocks()
  jest.useFakeTimers()
  global.fetch = jest.fn().mockResolvedValue({ ok: true }) as unknown as typeof fetch
})
afterEach(() => jest.useRealTimers())

async function wait(ms: number) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms)
  })
}

test('어드민 — MFA 상태 조회가 무응답이면 「불러오는 중」을 풀고 지연 안내', async () => {
  auth.mfa.listFactors.mockReturnValue(hang())
  render(<AccountSettings email="op@workdeck.work" />)
  await wait(20_000)
  expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/응답이 지연/))
  expect(screen.queryByText('불러오는 중...')).not.toBeInTheDocument()
})

test('어드민 — 비밀번호 변경은 현재 비밀번호와 함께 서버 라우트로 보내고 성공하면 로그아웃', async () => {
  auth.mfa.listFactors.mockResolvedValue({ data: { all: [] }, error: null })
  const signOut = jest.fn().mockResolvedValue({ error: null })
  ;(auth as Record<string, unknown>).signOut = signOut
  global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200 }) as unknown as typeof fetch
  const { container } = render(<AccountSettings email="op@workdeck.work" />)
  await wait(0)
  const [current, next, confirm] = Array.from(
    container.querySelectorAll('form input[type="password"]')
  )
  fireEvent.change(current, { target: { value: 'OldPass1!' } })
  fireEvent.change(next, { target: { value: 'Password1!' } })
  fireEvent.change(confirm, { target: { value: 'Password1!' } })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '비밀번호 변경' }))
  })
  await wait(0)
  const call = (global.fetch as jest.Mock).mock.calls.find(
    (c) => c[0] === '/api/admin/account/password'
  )
  expect(JSON.parse(call[1].body)).toEqual({
    currentPassword: 'OldPass1!',
    newPassword: 'Password1!',
  })
  expect(signOut).toHaveBeenCalledWith({ scope: 'local' })
})

test('어드민 — MFA 코드 칸에서 Enter 는 6자리일 때만 확인한다', async () => {
  auth.mfa.listFactors.mockResolvedValue({ data: { all: [] }, error: null })
  auth.mfa.enroll.mockResolvedValue({
    data: { id: 'f-new', totp: { qr_code: 'data:,', secret: 'S' } },
    error: null,
  })
  auth.mfa.challengeAndVerify.mockResolvedValue({ data: {}, error: null })
  render(<AccountSettings email="op@workdeck.work" />)
  await wait(0)
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '등록하기' }))
  })
  const input = screen.getByLabelText('인증 앱의 6자리 코드')

  fireEvent.change(input, { target: { value: '12345' } })
  await act(async () => {
    fireEvent.keyDown(input, { key: 'Enter' })
  })
  expect(auth.mfa.challengeAndVerify).not.toHaveBeenCalled()

  fireEvent.change(input, { target: { value: '123456' } })
  await act(async () => {
    fireEvent.keyDown(input, { key: 'Enter' })
  })
  expect(auth.mfa.challengeAndVerify).toHaveBeenCalledWith({ factorId: 'f-new', code: '123456' })
})
