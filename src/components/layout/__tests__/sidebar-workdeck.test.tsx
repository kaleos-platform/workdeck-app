import { render, screen } from '@testing-library/react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Sidebar } from '../sidebar'

let mockPathname = '/my-deck'
jest.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: jest.fn() }),
}))
jest.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ signOut: jest.fn() }) }))

beforeEach(() => {
  global.fetch = jest.fn().mockResolvedValue({ ok: false }) as unknown as typeof fetch
})

const SETTINGS_LABELS = [
  '외부 서비스 연결',
  '계정 설정',
  'AI 설정',
  '팀원 초대·관리',
  '업무 구독',
  '결제 수단·내역',
]

function visibleSettingsLabels() {
  return SETTINGS_LABELS.filter((name) => screen.queryByRole('link', { name }))
}

it('위쪽에는 홈과 AI 요청 승인만 있고 설정 항목은 접혀 있다', () => {
  render(<Sidebar mobile role="OWNER" isOwner />)
  expect(screen.getByRole('link', { name: '홈' })).toHaveAttribute('href', '/my-deck')
  expect(screen.getByRole('link', { name: 'AI 요청 승인' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '설정' })).toHaveAttribute('aria-expanded', 'false')
  expect(visibleSettingsLabels()).toEqual([])
})

it.each([
  ['MEMBER', false, ['외부 서비스 연결', '계정 설정']],
  ['ADMIN', false, ['외부 서비스 연결', '계정 설정', 'AI 설정', '팀원 초대·관리']],
  ['OWNER', true, SETTINGS_LABELS],
] as const)('%s 역할의 설정 그룹 항목', (role, isOwner, expected) => {
  mockPathname = '/settings/integrations'
  render(<Sidebar mobile role={role} isOwner={isOwner} />)
  expect(screen.getByRole('button', { name: '설정' })).toHaveAttribute('aria-expanded', 'true')
  expect(visibleSettingsLabels()).toEqual(expected)
})

it('workdeck 사이드바는 업무 전환 대신 로고 링크를 유지한다', () => {
  render(<Sidebar mobile role="OWNER" isOwner />)
  expect(screen.getByRole('link', { name: 'Workdeck 홈으로 이동' })).toHaveAttribute(
    'href',
    '/my-deck'
  )
  expect(screen.queryByRole('button', { name: /업무 전환/ })).not.toBeInTheDocument()
})

describe.each(['seller-hub', 'workdeck'] as const)('%s 작업 공간 위계', (variant) => {
  afterEach(() => localStorage.removeItem('workdeck:sidebar-collapsed'))

  it.each(['펼침', '접힘', '모바일'])(
    '%s에서 작업 공간은 한 번만 올바른 순서로 표시된다',
    (mode) => {
      const collapsed = mode === '접힘'
      if (collapsed) localStorage.setItem('workdeck:sidebar-collapsed', '1')
      render(
        <TooltipProvider>
          <Sidebar
            variant={variant}
            mobile={mode === '모바일'}
            currentSpaceId="a"
            spaces={[{ id: 'a', name: '워크덱', role: 'OWNER' }]}
          />
        </TooltipProvider>
      )
      const spaces = screen.getAllByRole('button', { name: /작업 공간 전환/ })
      expect(spaces).toHaveLength(1)
      const space = spaces[0]
      expect(space).toHaveAccessibleName('작업 공간 전환 — 현재 워크덱 (소유자)')
      const before = (a: HTMLElement, b: HTMLElement) =>
        expect(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      if (variant === 'seller-hub') {
        const deck = screen.getByRole('button', { name: /업무 전환/ })
        before(space, deck)
        if (collapsed) before(deck, screen.getByRole('button', { name: '사이드바 펼치기' }))
      } else {
        const header = collapsed
          ? screen.getByRole('button', { name: '사이드바 펼치기' })
          : screen.getByRole('link', { name: 'Workdeck 홈으로 이동' })
        before(header, space)
        expect(screen.queryByRole('button', { name: /업무 전환/ })).toBeNull()
      }
      if (!collapsed) expect(space).not.toHaveTextContent('작업 공간')
    }
  )
})
