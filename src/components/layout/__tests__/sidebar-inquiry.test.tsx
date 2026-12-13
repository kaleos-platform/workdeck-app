import { fireEvent, render, screen } from '@testing-library/react'
import { Sidebar } from '../sidebar'
import { TooltipProvider } from '@/components/ui/tooltip'
import { openWorkdeckInquiry } from '@/lib/inquiry/app-launcher'

jest.mock('next/navigation', () => ({
  usePathname: () => '/my-deck',
  useRouter: () => ({ push: jest.fn() }),
}))
jest.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ signOut: jest.fn() }) }))
jest.mock('@/lib/inquiry/app-launcher', () => ({ openWorkdeckInquiry: jest.fn() }))
jest.mock('@/components/feedback/feedback-dialog', () => ({
  FeedbackDialog: ({ open }: { open: boolean }) => (open ? <div>legacy-feedback</div> : null),
}))
let mockCollapsed = false
jest.mock('@/hooks/use-sidebar-collapsed', () => ({
  useSidebarCollapsed: () => ({
    collapsed: mockCollapsed,
    toggle: jest.fn(),
    expand: jest.fn(),
    mounted: true,
  }),
}))
beforeEach(() => {
  jest.clearAllMocks()
  global.fetch = jest.fn().mockRejectedValue(new Error('offline'))
})
afterEach(() => {
  delete process.env.NEXT_PUBLIC_APP_INQUIRY_ENABLED
  delete process.env.NEXT_PUBLIC_INQUIRY_FORM_ID
})
it.each([true, false])('접힘=%s: switch와 form ID가 있어야 문의하기로 연결한다', (collapsed) => {
  mockCollapsed = collapsed
  process.env.NEXT_PUBLIC_APP_INQUIRY_ENABLED = '1'
  process.env.NEXT_PUBLIC_INQUIRY_FORM_ID = 'form'
  render(
    <TooltipProvider>
      <Sidebar />
    </TooltipProvider>
  )
  const button = screen.getByRole('button', { name: '문의하기' })
  expect(button).toHaveAttribute('data-close-nav')
  fireEvent.click(button)
  expect(openWorkdeckInquiry).toHaveBeenCalledTimes(1)
  expect(screen.queryByText('legacy-feedback')).not.toBeInTheDocument()
})
it.each([
  [false, '', 'form'],
  [true, '', 'form'],
  [false, '1', ''],
  [true, '1', ''],
])('접힘=%s switch=%s form=%s: 기존 의견 남기기를 유지한다', (collapsed, enabled, form) => {
  mockCollapsed = collapsed as boolean
  process.env.NEXT_PUBLIC_APP_INQUIRY_ENABLED = enabled as string
  process.env.NEXT_PUBLIC_INQUIRY_FORM_ID = form as string
  render(
    <TooltipProvider>
      <Sidebar />
    </TooltipProvider>
  )
  const button = screen.getByRole('button', { name: '의견 남기기' })
  // 모바일 메뉴가 닫히면 메뉴 안의 의견 창도 함께 사라지므로 닫기 표시를 붙이지 않는다.
  expect(button).not.toHaveAttribute('data-close-nav')
  fireEvent.click(button)
  expect(screen.getByText('legacy-feedback')).toBeInTheDocument()
  expect(openWorkdeckInquiry).not.toHaveBeenCalled()
})
