import { render, screen } from '@testing-library/react'
import Page from '../page'

const requireOperator = jest.fn()
const getHeader = jest.fn()
let split = false
jest.mock('@/lib/admin/auth', () => ({ requireOperator: () => requireOperator() }))
jest.mock('@/lib/domain', () => ({
  buildAppUrl: () => 'https://app',
  buildAdminUrl: () => (split ? 'https://admin' : 'https://app'),
  isAdminHost: (h: string) => h === 'admin.example',
}))
jest.mock('next/headers', () => ({ headers: async () => ({ get: (k: string) => getHeader(k) }) }))
jest.mock('@/components/admin/admin-switch-account-button', () => ({
  AdminSwitchAccountButton: () => <button>switch</button>,
}))
jest.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND')
  },
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`)
  },
}))

beforeEach(() => {
  jest.clearAllMocks()
  split = false
  getHeader.mockReturnValue('admin.example')
})

test('로그인한 비운영자 → 이메일 카드', async () => {
  requireOperator.mockResolvedValue({ ok: false, reason: 'NOT_OPERATOR', signedInEmail: 'a@x.com' })
  render(await Page())
  expect(screen.getByText('이 계정은 운영 어드민 권한이 없습니다')).toBeTruthy()
  expect(screen.getByText(/a@x\.com/)).toBeTruthy()
})

test('미로그인 → 로그인 redirect', async () => {
  requireOperator.mockResolvedValue({ ok: false, reason: 'NOT_OPERATOR' })
  await expect(Page()).rejects.toThrow('REDIRECT:/login?redirectTo=%2Fadmin')
})

test('운영자 → /admin redirect', async () => {
  requireOperator.mockResolvedValue({ ok: true, user: {} })
  await expect(Page()).rejects.toThrow('REDIRECT:/admin')
})

test('MFA_REQUIRED → /admin redirect', async () => {
  requireOperator.mockResolvedValue({ ok: false, reason: 'MFA_REQUIRED', user: {} })
  await expect(Page()).rejects.toThrow('REDIRECT:/admin')
})

test('분리 도메인 + 비어드민 호스트 → notFound', async () => {
  split = true
  getHeader.mockReturnValue('app.example')
  await expect(Page()).rejects.toThrow('NOT_FOUND')
  expect(requireOperator).not.toHaveBeenCalled()
})
