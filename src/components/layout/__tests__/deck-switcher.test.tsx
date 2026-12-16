import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TooltipProvider } from '@/components/ui/tooltip'
import { DeckSwitcher } from '../deck-switcher'
import { MobileNavigation } from '../mobile-navigation'

jest.mock('next/navigation', () => ({
  usePathname: () => '/d/seller-ops/home',
  useRouter: () => ({ push: jest.fn() }),
}))
jest.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ signOut: jest.fn() }) }))
jest.mock('@/components/feedback/feedback-dialog', () => ({ FeedbackDialog: () => null }))

// jsdom은 페이지 이동을 지원하지 않는다. 실제 목적지와 이동은 모바일 E2E가 확인한다.
function preventLinkNavigation(event: MouseEvent) {
  if (event.target instanceof Element && event.target.closest('a[href]')) event.preventDefault()
}

beforeAll(() => document.addEventListener('click', preventLinkNavigation))
afterAll(() => document.removeEventListener('click', preventLinkNavigation))

const decks = [
  { id: 'seller-hub', name: '브랜드 운영' },
  { id: 'finance', name: '재무 관리' },
  { id: 'custom', name: '커스텀' },
]

function setup(props: Partial<React.ComponentProps<typeof DeckSwitcher>> = {}) {
  return render(
    <TooltipProvider>
      <DeckSwitcher variant="finance" decks={decks} collapsed={false} {...props} />
    </TooltipProvider>
  )
}

it('펼침 트리거는 현재 업무명을 보이고 메뉴 첫 항목이 내 워크덱 홈이다', async () => {
  setup()
  await userEvent.click(screen.getByRole('button', { name: '재무 관리 — 업무 전환' }))
  const items = await screen.findAllByRole('menuitem')
  expect(screen.getByRole('menu')).toHaveClass('bg-slate-900', 'text-white', 'border-white/10')
  expect(screen.getByRole('separator')).toHaveClass('bg-white/10')
  for (const item of items) expect(item).toHaveClass('focus:bg-white/10', 'focus:text-white')
  expect(items[0]).toHaveTextContent('내 워크덱 홈')
  expect(items[0]).toHaveAttribute('href', '/my-deck')
  expect(items.map((i) => i.textContent)).toEqual([
    '내 워크덱 홈',
    '브랜드 운영',
    '재무 관리',
    '커스텀',
  ])
})

it('다른 업무는 링크, 현재 업무는 비활성(링크 아님)', async () => {
  setup()
  await userEvent.click(screen.getByRole('button', { name: /업무 전환/ }))
  expect(await screen.findByRole('menuitem', { name: '브랜드 운영' })).toHaveAttribute(
    'href',
    '/d/seller-ops'
  )
  expect(screen.getByRole('menuitem', { name: '커스텀' })).toHaveAttribute('href', '/d/custom')
  const current = screen.getByRole('menuitem', { name: '재무 관리' })
  expect(current).toHaveAttribute('aria-disabled', 'true')
  expect(current).toHaveClass('data-[disabled]:opacity-100')
  expect(current).not.toHaveAttribute('href')
})

it('접힘 트리거는 aria-label 업무 전환', () => {
  setup({ collapsed: true })
  expect(screen.getByRole('button', { name: '업무 전환' })).toBeInTheDocument()
})

it('항목을 선택하면 onNavigate 가 호출된다', async () => {
  const onNavigate = jest.fn()
  setup({ onNavigate })
  await userEvent.click(screen.getByRole('button', { name: /업무 전환/ }))
  await userEvent.click(await screen.findByRole('menuitem', { name: '브랜드 운영' }))
  expect(onNavigate).toHaveBeenCalledTimes(1)
})

it('목록이 비어도 내 워크덱 홈은 있다', async () => {
  setup({ decks: [] })
  await userEvent.click(screen.getByRole('button', { name: /업무 전환/ }))
  expect(await screen.findByRole('menuitem', { name: '내 워크덱 홈' })).toBeInTheDocument()
})

it('트리거 이름은 목록과 같은 업무 이름(DeckApp.name)을 쓰고, 목록에 없으면 메타 이름', () => {
  setup({ decks: [{ id: 'finance', name: '재무 장부' }] })
  expect(screen.getByRole('button', { name: '재무 장부 — 업무 전환' })).toBeInTheDocument()
})

it('현재 업무가 목록에 없으면 메타 이름', () => {
  setup({ decks: [] })
  expect(screen.getByRole('button', { name: '재무 관리 — 업무 전환' })).toBeInTheDocument()
})

it('모바일에서는 시트 안에서 업무 목록을 펼치고 접으며 링크를 선택해야 시트가 닫힌다', async () => {
  const user = userEvent.setup()
  render(
    <TooltipProvider>
      <MobileNavigation variant="seller-hub" activeDecks={decks} />
    </TooltipProvider>
  )
  await user.click(screen.getByRole('button', { name: '메뉴 열기' }))
  const sheet = screen.getByRole('dialog', { name: '메뉴' })
  const trigger = within(sheet).getByRole('button', { name: /업무 전환/ })
  expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await user.click(trigger)
  expect(sheet).toBeVisible()
  expect(trigger).toHaveAttribute('aria-expanded', 'true')
  const home = within(sheet).getByRole('link', { name: '내 워크덱 홈' })
  expect(home).toHaveAttribute('href', '/my-deck')
  expect(document.getElementById(trigger.getAttribute('aria-controls')!)).toContainElement(home)
  const current = within(sheet).getByRole('button', { name: '브랜드 운영' })
  expect(current).toBeDisabled()
  expect(current).toHaveAttribute('aria-current', 'true')
  expect(within(sheet).queryByRole('link', { name: '브랜드 운영' })).toBeNull()
  await user.click(trigger)
  expect(trigger).toHaveAttribute('aria-expanded', 'false')
  expect(within(sheet).queryByRole('link', { name: '내 워크덱 홈' })).toBeNull()
  await user.click(trigger)
  await user.click(within(sheet).getByRole('link', { name: '재무 관리' }))
  expect(sheet).not.toBeInTheDocument()
})

it.each(['내 워크덱 홈', '브랜드 운영'])(
  '모바일에서 %s 링크를 누르면 onNavigate를 한 번 호출한다',
  async (name) => {
    const user = userEvent.setup()
    const onNavigate = jest.fn()
    setup({ mobile: true, onNavigate })
    await user.click(screen.getByRole('button', { name: /업무 전환/ }))
    expect(onNavigate).not.toHaveBeenCalled()
    await user.click(screen.getByRole('link', { name }))
    expect(onNavigate).toHaveBeenCalledTimes(1)
  }
)
