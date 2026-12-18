import { render, screen } from '@testing-library/react'
import { Sidebar } from '../sidebar'
import { TooltipProvider } from '@/components/ui/tooltip'

let mockPath = '/d/inquiry/home'
jest.mock('next/navigation', () => ({
  usePathname: () => mockPath,
  useRouter: () => ({ push: jest.fn() }),
}))
jest.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ signOut: jest.fn() }) }))
jest.mock('@/hooks/use-sidebar-collapsed', () => ({
  useSidebarCollapsed: () => ({
    collapsed: false,
    toggle: jest.fn(),
    expand: jest.fn(),
    mounted: true,
  }),
}))
beforeEach(() => {
  global.fetch = jest.fn().mockRejectedValue(new Error('offline'))
})

function renderNav(role: 'ADMIN' | 'MEMBER') {
  render(
    <TooltipProvider>
      <Sidebar variant="inquiry" role={role} />
    </TooltipProvider>
  )
  return ['현황', '문의함', '폼 관리', '응대 지식', '응대 설정'].flatMap((name) => {
    const el = screen.queryByRole('link', { name })
    return el ? [el] : []
  })
}

it('관리자는 현황 → 문의함 → 폼 → 응대 지식 → 설정 순서로 본다', () => {
  const links = renderNav('ADMIN')
  expect(links.map((l) => l.textContent)).toEqual([
    '현황',
    '문의함',
    '폼 관리',
    '응대 지식',
    '응대 설정',
  ])
  expect(links[0]).toHaveAttribute('href', '/d/inquiry/home')
  expect(links[1]).toHaveAttribute('href', '/d/inquiry/inbox')
  expect(links[0]).toHaveClass('bg-white/10')
  expect(links[1]).not.toHaveClass('bg-white/10')
})

it('일반 멤버는 현황·문의함만 본다', () => {
  expect(renderNav('MEMBER').map((l) => l.textContent)).toEqual(['현황', '문의함'])
})

it.each(['/d/inquiry/c/x', '/d/inquiry/inbox'])('%s 에서는 문의함이 활성', (p) => {
  mockPath = p
  const links = renderNav('ADMIN')
  expect(links[1]).toHaveClass('bg-white/10')
  expect(links[0]).not.toHaveClass('bg-white/10')
})
