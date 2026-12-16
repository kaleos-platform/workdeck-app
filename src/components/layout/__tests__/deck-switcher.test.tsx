import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TooltipProvider } from '@/components/ui/tooltip'
import { DeckSwitcher } from '../deck-switcher'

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

it('모바일 시트에서는 누르는 순간이 아니라 클릭이 끝나면 열고 선택 시에만 이동한다', async () => {
  const user = userEvent.setup()
  const onNavigate = jest.fn()
  setup({ mobile: true, onNavigate })
  const trigger = screen.getByRole('button', { name: /업무 전환/ })
  await user.pointer({ target: trigger, keys: '[MouseLeft>]' })
  expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await user.pointer({ target: trigger, keys: '[/MouseLeft]' })
  expect(await screen.findByRole('menuitem', { name: '내 워크덱 홈' })).toBeVisible()
  expect(onNavigate).not.toHaveBeenCalled()
  await user.click(screen.getByRole('menuitem', { name: '브랜드 운영' }))
  expect(onNavigate).toHaveBeenCalledTimes(1)
})
