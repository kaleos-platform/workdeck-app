import { render } from '@testing-library/react'
import { DeckShell } from '../deck-shell'

jest.mock('next/script', () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => <script {...props} />,
}))
jest.mock('@/lib/domain', () => ({ getAppOrigin: () => 'https://app.test' }))
const mockResolve = jest.fn()
jest.mock('@/lib/api-helpers', () => ({ resolveSpaceContext: () => mockResolve() }))
const mockListActiveDecks = jest.fn()
jest.mock('@/lib/workspace-shell', () => ({
  listActiveDecks: (id: string) => mockListActiveDecks(id),
}))
const mockSidebar = jest.fn()
jest.mock('@/lib/spaces/current-space', () => ({
  listMemberships: jest.fn().mockResolvedValue([]),
}))
jest.mock('@/components/layout/header', () => ({ Header: () => null }))
jest.mock('@/components/layout/sidebar', () => ({
  Sidebar: (props: unknown) => {
    mockSidebar(props)
    return null
  },
}))
jest.mock('@/components/layout/mobile-navigation', () => ({ MobileNavigation: () => null }))
jest.mock('@/components/layout/space-fetch-guard', () => ({ SpaceFetchGuard: () => null }))
beforeEach(() => {
  jest.clearAllMocks()
  mockResolve.mockResolvedValue({ error: {} })
})
afterEach(() => {
  delete process.env.NEXT_PUBLIC_APP_INQUIRY_ENABLED
  delete process.env.NEXT_PUBLIC_INQUIRY_FORM_ID
})
it.each([
  ['1', '12345678', true],
  ['', '12345678', false],
  ['1', '', false],
])('switch=%s form=%s: Script의 삽입 조건과 API 계약', async (enabled, formId, expected) => {
  process.env.NEXT_PUBLIC_APP_INQUIRY_ENABLED = enabled as string
  process.env.NEXT_PUBLIC_INQUIRY_FORM_ID = formId as string
  const { container } = render(await DeckShell({ variant: 'workdeck', children: null }))
  const scripts = container.querySelectorAll('#workdeck-app-inquiry')
  expect(scripts).toHaveLength(expected ? 1 : 0)
  if (expected) {
    expect(scripts[0]).toHaveAttribute('src', 'https://app.test/inquiry/embed.js')
    expect(scripts[0]).toHaveAttribute('data-form', formId)
    expect(scripts[0]).toHaveAttribute('data-mode', 'api')
    expect(scripts[0]).toHaveAttribute('data-source', 'app')
    expect(scripts[0]).toHaveAttribute('strategy', 'afterInteractive')
  }
})

describe('업무 전환 목록', () => {
  const ctx = { user: { id: 'u1' }, space: { id: 'sp1' } }
  const sidebarDecks = () => mockSidebar.mock.calls[0][0].activeDecks

  it('prop 이 없으면 Space 의 사용 중인 업무를 조회해 Sidebar 에 넘긴다', async () => {
    mockResolve.mockResolvedValue(ctx)
    mockListActiveDecks.mockResolvedValue([{ id: 'finance', name: '재무 관리' }])
    render(await DeckShell({ variant: 'finance', children: null }))
    expect(mockListActiveDecks).toHaveBeenCalledWith('sp1')
    expect(sidebarDecks()).toEqual([{ id: 'finance', name: '재무 관리' }])
  })

  it('prop 이 있으면 조회하지 않는다', async () => {
    mockResolve.mockResolvedValue(ctx)
    const decks = [{ id: 'x', name: 'X' }]
    render(await DeckShell({ variant: 'finance', activeDecks: decks, children: null }))
    expect(mockListActiveDecks).not.toHaveBeenCalled()
    expect(sidebarDecks()).toBe(decks)
  })

  it('조회가 실패해도 셸은 그려지고 목록은 빈 배열이다', async () => {
    mockResolve.mockResolvedValue(ctx)
    mockListActiveDecks.mockRejectedValue(new Error('db'))
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    render(await DeckShell({ variant: 'finance', children: null }))
    expect(sidebarDecks()).toEqual([])
    spy.mockRestore()
  })
})
