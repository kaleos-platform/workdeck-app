import { act, fireEvent, render, screen } from '@testing-library/react'
import { MobileNavigation } from '../mobile-navigation'

let mockPathname = '/d/recruiting'
jest.mock('next/navigation', () => ({ usePathname: () => mockPathname }))
jest.mock('../sidebar', () => ({
  Sidebar: ({ onNavigate }: { onNavigate?: () => void }) => (
    <>
      <a href="https://example.invalid/applications">지원자</a>
      <button type="button" onClick={onNavigate}>
        업무 선택
      </button>
    </>
  ),
}))

it('모바일 메뉴를 열고 항목을 선택하면 메뉴를 닫는다', () => {
  render(<MobileNavigation variant="recruiting" />)
  expect(screen.queryByRole('link', { name: '지원자' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '메뉴 열기' }))
  expect(screen.getByRole('dialog', { name: '메뉴' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('link', { name: '지원자' }))
  expect(screen.queryByRole('dialog', { name: '메뉴' })).not.toBeInTheDocument()
})

it('Sidebar 의 onNavigate 를 호출하면 메뉴를 닫는다(포털 메뉴 항목 대응)', () => {
  render(<MobileNavigation variant="recruiting" />)
  fireEvent.click(screen.getByRole('button', { name: '메뉴 열기' }))
  fireEvent.click(screen.getByRole('button', { name: '업무 선택' }))
  expect(screen.queryByRole('dialog', { name: '메뉴' })).not.toBeInTheDocument()
})

it('브라우저 이동으로 경로가 바뀌면 열린 메뉴를 닫는다', () => {
  mockPathname = '/d/recruiting'
  const view = render(<MobileNavigation variant="recruiting" />)
  fireEvent.click(screen.getByRole('button', { name: '메뉴 열기' }))
  mockPathname = '/d/recruiting/applications'
  view.rerender(<MobileNavigation variant="recruiting" />)
  expect(screen.queryByRole('dialog', { name: '메뉴' })).not.toBeInTheDocument()
})

it('데스크톱 폭으로 바뀌면 열린 메뉴를 닫는다', () => {
  let change: ((event: { matches: boolean }) => void) | undefined
  window.matchMedia = jest.fn().mockReturnValue({
    addEventListener: (_: string, callback: typeof change) => {
      change = callback
    },
    removeEventListener: jest.fn(),
  })
  render(<MobileNavigation variant="recruiting" />)
  fireEvent.click(screen.getByRole('button', { name: '메뉴 열기' }))
  act(() => {
    change?.({ matches: true })
  })
  expect(screen.queryByRole('dialog', { name: '메뉴' })).not.toBeInTheDocument()
})
