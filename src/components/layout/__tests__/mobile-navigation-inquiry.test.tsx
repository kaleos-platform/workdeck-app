import { fireEvent, render, screen } from '@testing-library/react'
import { MobileNavigation } from '../mobile-navigation'
import { TooltipProvider } from '@/components/ui/tooltip'
import { openWorkdeckInquiry } from '@/lib/inquiry/app-launcher'

jest.mock('next/navigation', () => ({
  usePathname: () => '/my-deck',
  useRouter: () => ({ push: jest.fn() }),
}))
jest.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ signOut: jest.fn() }) }))
jest.mock('@/lib/inquiry/app-launcher', () => ({ openWorkdeckInquiry: jest.fn() }))

it('모바일 메뉴의 의견 남기기는 메뉴를 닫고 문의 패널을 연다', () => {
  process.env.NEXT_PUBLIC_APP_INQUIRY_ENABLED = '1'
  process.env.NEXT_PUBLIC_INQUIRY_FORM_ID = 'form'
  global.fetch = jest.fn().mockRejectedValue(new Error('offline'))
  render(
    <TooltipProvider>
      <MobileNavigation />
    </TooltipProvider>
  )
  fireEvent.click(screen.getByRole('button', { name: '메뉴 열기' }))
  fireEvent.click(screen.getByRole('button', { name: '의견 남기기' }))
  expect(screen.queryByRole('dialog', { name: '메뉴' })).not.toBeInTheDocument()
  expect(openWorkdeckInquiry).toHaveBeenCalledTimes(1)
})
