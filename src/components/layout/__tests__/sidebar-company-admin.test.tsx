import { render, screen } from '@testing-library/react'
import { Sidebar } from '../sidebar'
import { TooltipProvider } from '@/components/ui/tooltip'

jest.mock('next/navigation', () => ({
  usePathname: () => '/d/company-admin/documents',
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

it('MEMBER에게도 서류함 → 설정을 보이고 현재 화면만 활성이다', () => {
  render(
    <TooltipProvider>
      <Sidebar variant="company-admin" role="MEMBER" />
    </TooltipProvider>
  )
  const documents = screen.getByRole('link', { name: '서류함' })
  const settings = screen.getByRole('link', { name: '설정' })
  expect(documents).toHaveAttribute('href', '/d/company-admin/documents')
  expect(settings).toHaveAttribute('href', '/d/company-admin/settings')
  expect(documents.compareDocumentPosition(settings)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  expect(documents).toHaveClass('bg-white/10')
  expect(settings).not.toHaveClass('bg-white/10')
})
