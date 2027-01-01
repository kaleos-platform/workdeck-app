import { render, screen } from '@testing-library/react'
import { Sidebar } from '../sidebar'
import { TooltipProvider } from '@/components/ui/tooltip'

let mockPath = '/d/naver-ads'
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

function renderNav() {
  render(
    <TooltipProvider>
      <Sidebar variant="naver-ads" role="MEMBER" />
    </TooltipProvider>
  )
  return ['개요', '검색어 성과'].map((name) => screen.getByRole('link', { name }))
}

it('섹션 제목 아래 개요 → 검색어 성과 순서로 본다', () => {
  const links = renderNav()
  // 머리글(브랜드 영역)에도 같은 이름이 있어 섹션 제목은 <p>로 찾는다
  const title = screen.getAllByText('네이버 광고 관리').find((el) => el.tagName === 'P')
  expect(title).toBeDefined()
  expect(title!.compareDocumentPosition(links[0]!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  expect(links[0]!.compareDocumentPosition(links[1]!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  expect(links[0]).toHaveAttribute('href', '/d/naver-ads')
  expect(links[1]).toHaveAttribute('href', '/d/naver-ads/search-terms')
  expect(links[0]).toHaveClass('bg-white/10')
  expect(links[1]).not.toHaveClass('bg-white/10')
})

it('개요는 정확히 일치할 때만 활성이다', () => {
  mockPath = '/d/naver-ads/search-terms'
  const links = renderNav()
  expect(links[1]).toHaveClass('bg-white/10')
  expect(links[0]).not.toHaveClass('bg-white/10')
})
