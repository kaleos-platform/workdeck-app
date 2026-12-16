import { fireEvent, render, screen } from '@testing-library/react'
import { CredentialForm } from '../credential-form'

jest.mock('@/hooks/use-current-space', () => ({ useCurrentSpaceName: () => '테스트 공간' }))
jest.mock('@/lib/auth/mfa-client', () => ({ fetchWithMfa: jest.fn() }))

const originalFetch = global.fetch
afterEach(() => {
  global.fetch = originalFetch
})

test('계정 수정 취소 시 원래 ID와 수정 버튼 초점을 복원한다', async () => {
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ credential: { loginId: 'original' }, isConnected: true }),
  })
  render(<CredentialForm />)
  const edit = () => screen.getByRole('button', { name: '수정' })
  await screen.findByText('연결됨')
  expect(edit()).not.toHaveFocus()
  fireEvent.click(edit())
  fireEvent.change(screen.getByLabelText('쿠팡 로그인 ID'), { target: { value: 'changed' } })
  fireEvent.click(screen.getByRole('button', { name: '취소' }))
  expect(screen.getByText('original')).toBeVisible()
  expect(edit()).toHaveFocus()
  expect(global.fetch).toHaveBeenCalledTimes(1)
})
