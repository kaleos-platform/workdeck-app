import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import * as mod from '../space-switcher'

const assign = jest.fn()
beforeEach(() => {
  jest.resetAllMocks()
  // 전환 중 상태는 모듈 단위(사이드바·홈 공유)라 테스트마다 푼다.
  mod.resetSpaceSwitchForTest()
})

const two = [
  { id: 'sp-a', name: 'Space A', role: 'OWNER' as const },
  { id: 'sp-b', name: 'Space B', role: 'MEMBER' as const },
]
const postStatus = (status: number) => {
  global.fetch = jest.fn(async () => ({ ok: status < 400, status })) as unknown as typeof fetch
}

describe('SpaceSwitcher (사이드바)', () => {
  it('하나여도 메뉴가 열리고 「새 작업 공간 만들기」가 있다', async () => {
    const { SpaceSwitcher } = mod
    render(<SpaceSwitcher spaces={[two[0]]} currentSpaceId="sp-a" navigate={assign} />)
    expect(screen.getByText('Space A')).toBeInTheDocument()
    expect(screen.getByText('소유자')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /작업 공간 전환/ }))
    const item = await screen.findByRole('menuitem', { name: /새 작업 공간 만들기/ })
    expect(screen.getByRole('menu')).toHaveClass('bg-slate-900', 'text-white', 'border-white/10')
    expect(screen.getByRole('menuitemradio')).toHaveClass('focus:bg-white/10', 'focus:text-white')
    expect(item).toHaveClass('focus:bg-white/10', 'focus:text-white')
    expect(item).not.toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(item)
    expect(await screen.findByRole('dialog', { name: '새 작업 공간 만들기' })).toBeInTheDocument()
  })

  it('소유 공간이 5개면 만들기 항목이 비활성이고 안내가 보인다', async () => {
    const { SpaceSwitcher } = mod
    const five = Array.from({ length: 5 }, (_, i) => ({
      id: `sp-${i}`,
      name: `Space ${i}`,
      role: 'OWNER' as const,
    }))
    render(<SpaceSwitcher spaces={five} currentSpaceId="sp-0" navigate={assign} />)
    await userEvent.click(screen.getByRole('button', { name: /작업 공간 전환/ }))
    const item = await screen.findByRole('menuitem', { name: /새 작업 공간 만들기/ })
    expect(item).toHaveAttribute('aria-disabled', 'true')
    expect(item).toHaveClass('text-zinc-400')
    expect(item).not.toHaveClass('aria-disabled:opacity-50')
    expect(
      screen.getByText('소유한 작업 공간은 5개까지입니다. 더 필요하면 문의해 주세요.')
    ).toBeInTheDocument()
    // 키보드로 닿을 수 있지만 선택해도 Dialog 가 열리지 않는다
    await userEvent.click(item)
    expect(screen.queryByRole('dialog', { name: '새 작업 공간 만들기' })).not.toBeInTheDocument()
  })

  it('소유자가 아닌 공간은 5개 한도에 세지 않는다', async () => {
    const { SpaceSwitcher } = mod
    const mixed = [
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `sp-${i}`,
        name: `Space ${i}`,
        role: 'OWNER' as const,
      })),
      { id: 'sp-m', name: 'Member', role: 'MEMBER' as const },
    ]
    render(<SpaceSwitcher spaces={mixed} currentSpaceId="sp-0" navigate={assign} />)
    await userEvent.click(screen.getByRole('button', { name: /작업 공간 전환/ }))
    expect(
      await screen.findByRole('menuitem', { name: /새 작업 공간 만들기/ })
    ).not.toHaveAttribute('aria-disabled', 'true')
  })

  it('목록이 없으면(레거시 계정) 아무것도 그리지 않는다', () => {
    const { SpaceSwitcher } = mod
    const { container } = render(
      <SpaceSwitcher spaces={[]} currentSpaceId={null} navigate={assign} />
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('여러 개면 메뉴에서 고르고 → POST 성공 후 /my-deck 로 이동', async () => {
    postStatus(204)
    const { SpaceSwitcher } = mod
    render(<SpaceSwitcher spaces={two} currentSpaceId="sp-a" navigate={assign} />)
    await userEvent.click(screen.getByRole('button', { name: /작업 공간 전환/ }))
    const current = await screen.findByRole('menuitemradio', { name: /Space A/ })
    expect(current).toHaveAttribute('aria-checked', 'true')
    await userEvent.click(screen.getByRole('menuitemradio', { name: /Space B/ }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/my-deck'))
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/spaces/current',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ spaceId: 'sp-b' }) })
    )
  })

  it('접힘 상태는 아바타 버튼에 이름·권한을 접근 가능한 이름으로 준다', () => {
    const { SpaceSwitcher } = mod
    render(<SpaceSwitcher spaces={two} currentSpaceId="sp-a" collapsed navigate={assign} />)
    expect(
      screen.getByRole('button', { name: '작업 공간 전환 — 현재 Space A (소유자)' })
    ).toBeInTheDocument()
  })
})

describe('SpaceContext (내 워크덱 홈 맥락 줄)', () => {
  it('현재 공간 이름·권한만 보이고 권한 설명은 눌러야 보인다', async () => {
    const { SpaceContext } = mod
    render(<SpaceContext spaces={two} currentSpaceId="sp-a" navigate={assign} />)
    expect(screen.getByText('Space A')).toBeInTheDocument()
    expect(screen.queryByText(/결제·구독/)).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '내 권한 소유자 안내' }))
    expect(await screen.findByText(/결제·구독/)).toBeInTheDocument()
  })

  it('하나면 전환 메뉴가 없다', () => {
    const { SpaceContext } = mod
    render(<SpaceContext spaces={[two[0]]} currentSpaceId="sp-a" navigate={assign} />)
    expect(screen.queryByRole('button', { name: /작업 공간 전환/ })).toBeNull()
  })

  it('전환 메뉴에서 고르면 POST 후 /my-deck', async () => {
    postStatus(204)
    const { SpaceContext } = mod
    render(<SpaceContext spaces={two} currentSpaceId="sp-a" navigate={assign} />)
    await userEvent.click(screen.getByRole('button', { name: /작업 공간 전환/ }))
    expect(await screen.findByRole('menu')).toHaveClass('bg-popover')
    const other = screen.getByRole('menuitemradio', { name: /Space B/ })
    expect(other).toHaveClass('focus:bg-accent', 'focus:text-accent-foreground')
    // 항목은 이름과 역할 이름만 같은 줄에(역할 설명 없음)
    expect(within(other).getByText('구성원')).toHaveClass('text-muted-foreground')
    expect(within(other).queryByText(/·/)).toBeNull()
    await userEvent.click(other)
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/my-deck'))
  })

  it('실패(404)면 이동하지 않고 안내', async () => {
    postStatus(404)
    const { SpaceContext } = mod
    render(<SpaceContext spaces={two} currentSpaceId="sp-a" navigate={assign} />)
    await userEvent.click(screen.getByRole('button', { name: /작업 공간 전환/ }))
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /Space B/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('소속되어 있지 않습니다')
    expect(assign).not.toHaveBeenCalled()
  })

  it('요청 중 다시 골라도 요청은 하나(사이드바와 공유 잠금)', async () => {
    let resolve!: (v: unknown) => void
    global.fetch = jest.fn(() => new Promise((r) => (resolve = r))) as unknown as typeof fetch
    const { SpaceContext, SpaceSwitcher } = mod
    render(
      <>
        <SpaceSwitcher spaces={two} currentSpaceId="sp-a" navigate={assign} />
        <SpaceContext spaces={two} currentSpaceId="sp-a" navigate={assign} />
      </>
    )
    const [sidebar, home] = screen.getAllByRole('button', { name: /작업 공간 전환/ })
    await userEvent.click(home)
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /Space B/ }))
    await waitFor(() => expect(sidebar).toBeDisabled())
    expect(global.fetch).toHaveBeenCalledTimes(1)
    resolve({ ok: true, status: 204 })
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/my-deck'))
  })
})
