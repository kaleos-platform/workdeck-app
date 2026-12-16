import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { AccountSettingsForm } from '../account-settings-form'

const mockUpdateUser = jest.fn()
const mockStepUp = jest.fn()
jest.mock('@/lib/supabase/client', () => ({
  createClient: () => ({ auth: { updateUser: mockUpdateUser } }),
}))
jest.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { email: 'a@b.c' } }) }))
jest.mock('@/components/auth/mfa-step-up-dialog', () => ({ requestMfaStepUp: () => mockStepUp() }))
jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }))

const AAL2_ERROR = {
  code: 'insufficient_aal',
  message: 'AAL2 session is required to update email or password when MFA is enabled.',
}

function submit() {
  render(<AccountSettingsForm />)
  fireEvent.change(screen.getByLabelText('새 비밀번호'), { target: { value: 'newpass123' } })
  fireEvent.change(screen.getByLabelText('새 비밀번호 확인'), { target: { value: 'newpass123' } })
  fireEvent.click(screen.getByRole('button', { name: '비밀번호 변경' }))
}

beforeEach(() => {
  mockUpdateUser.mockReset()
  mockStepUp.mockReset()
  jest.mocked(toast.error).mockClear()
  jest.mocked(toast.success).mockClear()
})

test('aal2 가 필요하면 제자리 2단계 인증 후 한 번 다시 바꾼다', async () => {
  mockUpdateUser.mockResolvedValueOnce({ error: AAL2_ERROR }).mockResolvedValueOnce({ error: null })
  mockStepUp.mockResolvedValue('verified')
  submit()
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith('비밀번호를 변경했습니다'))
  expect(mockStepUp).toHaveBeenCalledTimes(1)
  expect(mockUpdateUser).toHaveBeenCalledTimes(2)
})

test('2단계 인증을 취소하면 다시 시도하지 않고 한국어로 안내한다', async () => {
  mockUpdateUser.mockResolvedValueOnce({ error: AAL2_ERROR })
  mockStepUp.mockResolvedValue('cancelled')
  submit()
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith('2단계 인증을 마쳐야 비밀번호를 바꿀 수 있습니다')
  )
  expect(mockUpdateUser).toHaveBeenCalledTimes(1)
})

test('인증 앱이 없는 계정은 단계 인증 없이 바로 바꾼다', async () => {
  mockUpdateUser.mockResolvedValueOnce({ error: null })
  submit()
  await waitFor(() => expect(toast.success).toHaveBeenCalled())
  expect(mockStepUp).not.toHaveBeenCalled()
})
