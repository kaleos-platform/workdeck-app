import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { AccountSettingsForm } from '../account-settings-form'

const mockFetchWithMfa = jest.fn()
jest.mock('@/lib/auth/mfa-client', () => ({
  fetchWithMfa: (...args: unknown[]) => mockFetchWithMfa(...args),
  redirectIfMfaRequired: async () => false,
}))
jest.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { email: 'a@b.c' } }) }))
const mockClientSignOut = jest.fn().mockResolvedValue({ error: null })
jest.mock('@/lib/supabase/client', () => ({ createClient: () => ({ auth: { signOut: mockClientSignOut } }) }))
jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }))

// jsdom 에는 Response 가 없다 — 폼이 쓰는 필드만 흉내 낸다
const json = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
})

function mockHasPassword(has: boolean) {
  global.fetch = jest.fn().mockResolvedValue(json(200, { hasPassword: has })) as never
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

beforeEach(() => {
  mockFetchWithMfa.mockReset()
  jest.mocked(toast.error).mockClear()
  jest.mocked(toast.success).mockClear()
})

test('비밀번호가 있는 계정은 현재 비밀번호와 함께 보낸다', async () => {
  mockHasPassword(true)
  mockFetchWithMfa.mockResolvedValue(json(200, { ok: true }))
  render(<AccountSettingsForm />)
  fill('현재 비밀번호', 'oldpass123')
  fill('새 비밀번호', 'newpass123')
  fill('새 비밀번호 확인', 'newpass123')
  fireEvent.click(screen.getByRole('button', { name: '비밀번호 변경' }))
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith('비밀번호를 변경했습니다. 새 비밀번호로 다시 로그인해 주세요')
  )
  expect(mockClientSignOut).toHaveBeenCalledWith({ scope: 'local' })
  const [url, init] = mockFetchWithMfa.mock.calls[0]
  expect(url).toBe('/api/account/password')
  expect(JSON.parse(init.body)).toEqual({ currentPassword: 'oldpass123', newPassword: 'newpass123' })
})

test('비밀번호가 없는 계정은 현재 비밀번호 칸이 없다', async () => {
  mockHasPassword(false)
  render(<AccountSettingsForm />)
  await waitFor(() => expect(screen.queryByLabelText('현재 비밀번호')).not.toBeInTheDocument())
})

test('서버 오류 문구를 그대로 보인다', async () => {
  mockHasPassword(true)
  mockFetchWithMfa.mockResolvedValue(json(400, { message: '현재 비밀번호가 맞지 않습니다' }))
  render(<AccountSettingsForm />)
  fill('현재 비밀번호', 'wrong')
  fill('새 비밀번호', 'newpass123')
  fill('새 비밀번호 확인', 'newpass123')
  fireEvent.click(screen.getByRole('button', { name: '비밀번호 변경' }))
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('현재 비밀번호가 맞지 않습니다'))
  expect(toast.success).not.toHaveBeenCalled()
})
