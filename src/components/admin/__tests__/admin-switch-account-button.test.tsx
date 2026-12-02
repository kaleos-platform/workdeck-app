import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AdminSwitchAccountButton } from '../admin-switch-account-button'

const signOut = jest.fn()
jest.mock('@/lib/supabase/client', () => ({
  createClient: () => ({ auth: { signOut: (o: unknown) => signOut(o) } }),
}))

const assign = jest.fn()
beforeEach(() => jest.clearAllMocks())

const click = () => fireEvent.click(screen.getByRole('button'))

test('성공 → local signOut 후 로그인으로 이동', async () => {
  signOut.mockResolvedValue({ error: null })
  render(<AdminSwitchAccountButton navigate={assign} />)
  click()
  await waitFor(() => expect(assign).toHaveBeenCalledWith('/login?redirectTo=%2Fadmin'))
  expect(signOut).toHaveBeenCalledWith({ scope: 'local' })
})

test('error 반환 → 알림 표시, 이동 안 함, 버튼 복구', async () => {
  signOut.mockResolvedValue({ error: new Error('x') })
  render(<AdminSwitchAccountButton navigate={assign} />)
  click()
  expect((await screen.findByRole('alert')).textContent).toContain('로그아웃하지 못했습니다')
  expect(assign).not.toHaveBeenCalled()
  expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(false)
})

test('예외 → 알림 표시', async () => {
  signOut.mockRejectedValue(new Error('boom'))
  render(<AdminSwitchAccountButton navigate={assign} />)
  click()
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(assign).not.toHaveBeenCalled()
})
