import AdminLayout from '../layout'

const requireOperator = jest.fn()
jest.mock('@/lib/admin/auth', () => ({ requireOperator: () => requireOperator() }))
jest.mock('@/lib/admin/permissions', () => ({ visibleAdminNav: () => [] }))
jest.mock('@/components/theme-toggle', () => ({ ThemeToggle: () => null }))
jest.mock('@/components/admin/admin-user-menu', () => ({ AdminUserMenu: () => null }))
jest.mock('@/components/admin/admin-mobile-nav', () => ({ AdminMobileNav: () => null }))
jest.mock('next/link', () => ({ __esModule: true, default: () => null }))
jest.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND')
  },
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`)
  },
}))

beforeEach(() => jest.clearAllMocks())

test('로그인한 비운영자 → 계정 전환 안내로 redirect', async () => {
  requireOperator.mockResolvedValue({ ok: false, reason: 'NOT_OPERATOR', signedInEmail: 'a@x.com' })
  await expect(AdminLayout({ children: null })).rejects.toThrow('REDIRECT:/auth/admin-switch')
})

test('미로그인 → notFound', async () => {
  requireOperator.mockResolvedValue({ ok: false, reason: 'NOT_OPERATOR' })
  await expect(AdminLayout({ children: null })).rejects.toThrow('NOT_FOUND')
})

test('MFA_REQUIRED → mfa redirect 유지', async () => {
  requireOperator.mockResolvedValue({ ok: false, reason: 'MFA_REQUIRED', user: {} })
  await expect(AdminLayout({ children: null })).rejects.toThrow('REDIRECT:/auth/mfa')
})

test('운영자 → children 렌더', async () => {
  requireOperator.mockResolvedValue({ ok: true, user: { email: 'op@x.com', permissions: [] } })
  await expect(AdminLayout({ children: 'child' })).resolves.toBeTruthy()
})
