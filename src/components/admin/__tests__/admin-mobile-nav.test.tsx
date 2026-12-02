import { render, screen, within, fireEvent } from '@testing-library/react'
import { AdminMobileNav } from '../admin-mobile-nav'

let mockPathname = '/admin'
jest.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }),
}))
jest.mock('@/lib/supabase/client', () => ({
  createClient: () => ({ auth: { signOut: jest.fn() } }),
}))

const items = [
  { href: '/admin', label: '대시보드' },
  { href: '/admin/users', label: '사용자' },
]

function open(path: string) {
  mockPathname = path
  render(<AdminMobileNav items={items} email="op@x.com" />)
  fireEvent.click(screen.getByRole('button', { name: '메뉴 열기' }))
  return within(screen.getByRole('dialog'))
}

it('전달받은 항목만 렌더하고 계정 영역을 둔다', () => {
  const dialog = open('/admin')
  const nav = within(dialog.getByRole('navigation'))
  expect(nav.getAllByRole('link').map((a) => a.textContent)).toEqual(['대시보드', '사용자'])
  expect(dialog.getByText('op@x.com')).toBeInTheDocument()
  expect(dialog.getByRole('link', { name: '계정 설정' })).toHaveAttribute('href', '/admin/account')
  expect(dialog.getByRole('button', { name: '로그아웃' })).toBeInTheDocument()
})

it('하위 경로는 해당 메뉴를 현재로 표시하고 /admin 은 정확히 일치할 때만', () => {
  const dialog = open('/admin/users/123')
  expect(dialog.getByRole('link', { name: '사용자' })).toHaveAttribute('aria-current', 'page')
  expect(dialog.getByRole('link', { name: '대시보드' })).not.toHaveAttribute('aria-current')
})

it('/admin 에서는 대시보드만 현재', () => {
  const dialog = open('/admin')
  expect(dialog.getByRole('link', { name: '대시보드' })).toHaveAttribute('aria-current', 'page')
  expect(dialog.getByRole('link', { name: '사용자' })).not.toHaveAttribute('aria-current')
})
