import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ApprovalIndicatorProvider } from '../approval-indicator-provider'
import { Header } from '../header'
import { Sidebar } from '../sidebar'
import type { DeckVariant } from '@/lib/deck-meta'

let mockPathname = '/d/finance'
jest.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: jest.fn() }),
}))
jest.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { email: 'test@example.test' } }) }))
const item = {
  id: 'id1',
  deckKey: 'finance',
  safeSummary: '거래 재분류',
  createdAt: new Date().toISOString(),
  reviewOnlyPath: null,
}
const data = {
  total: 104,
  items: [
    item,
    {
      ...item,
      id: 'id2',
      deckKey: 'inquiry',
      safeSummary: '문의 답장 발송',
      reviewOnlyPath: '/d/inquiry/c/abc',
    },
  ],
}
const response = (body: unknown = data, status = 200) => ({
  ok: status === 200,
  status,
  json: async () => body,
})
const request = jest.fn()
function ui(variant: DeckVariant = 'finance', key = 'a') {
  const hub = variant === 'workdeck'
  return (
    <ApprovalIndicatorProvider key={key} enabled hub={hub}>
      <Header variant={variant} />
      {hub && (
        <>
          <Sidebar mobile />
          <Sidebar mobile />
        </>
      )}
    </ApprovalIndicatorProvider>
  )
}
beforeEach(() => {
  mockPathname = '/d/finance'
  global.fetch = request.mockReset().mockResolvedValue(response())
})
afterEach(() => {
  jest.restoreAllMocks()
  jest.useRealTimers()
})

it.each([
  'seller-hub',
  'finance',
  'coupang-ads',
  'naver-ads',
  'company-admin',
  'inquiry',
  'recruiting',
  'sales-content',
] as const)('%s 덱에서 99+ 상한과 실제 대기 수를 표시한다', async (variant) => {
  render(ui(variant))
  expect(await screen.findByRole('button', { name: 'AI 요청 승인, 대기 104건' })).toHaveTextContent(
    '99+'
  )
})

it('열기·상세·전용 검토·전체 보기 링크와 닫기를 지원한다', async () => {
  render(ui())
  const button = await screen.findByRole('button', { name: /대기 104건/ })
  fireEvent.click(button)
  expect(await screen.findByRole('link', { name: /재무 관리.*방금.*거래 재분류/ })).toHaveAttribute(
    'href',
    '/approvals?actionId=id1'
  )
  expect(screen.getByRole('link', { name: /문의 답장 발송/ })).toHaveAttribute(
    'href',
    '/d/inquiry/c/abc'
  )
  expect(screen.getByRole('link', { name: /전체 보기/ })).toHaveAttribute('href', '/approvals')
  expect(request).toHaveBeenCalledTimes(2)
  fireEvent.keyDown(document, { key: 'Escape' })
  await waitFor(() => expect(button).toHaveFocus())
})
it('허브에서는 사이드바 두 개에 조회와 수량을 공유한다', async () => {
  request.mockResolvedValue(response({ total: 110, items: [] }))
  render(ui('workdeck'))
  expect(await screen.findAllByText('99+')).toHaveLength(2)
  expect(screen.queryByRole('button', { name: /AI 요청 승인/ })).toBeNull()
  expect(request).toHaveBeenCalledTimes(1)
  expect(request.mock.calls[0][0]).toBe('/api/agent/actions?status=PENDING&view=indicator&limit=0')
})
it('주기 조회 없이 경로·이벤트와 30초 이상 지난 탭 복귀만 갱신한다', async () => {
  jest.useFakeTimers()
  const visibility = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const { rerender, unmount } = render(ui())
  await act(async () => {
    jest.advanceTimersByTime(120000)
  })
  expect(request).toHaveBeenCalledTimes(1)
  mockPathname = '/d/finance/accounts'
  rerender(ui())
  await act(async () => {
    window.dispatchEvent(new Event('workdeck:approvals-changed'))
  })
  expect(request).toHaveBeenCalledTimes(3)
  const change = () => document.dispatchEvent(new Event('visibilitychange'))
  visibility.mockReturnValue('hidden')
  change()
  window.dispatchEvent(new Event('workdeck:approvals-changed'))
  jest.advanceTimersByTime(29999)
  visibility.mockReturnValue('visible')
  change()
  expect(request).toHaveBeenCalledTimes(3)
  visibility.mockReturnValue('hidden')
  change()
  jest.advanceTimersByTime(1)
  visibility.mockReturnValue('visible')
  await act(async () => {
    change()
  })
  expect(request).toHaveBeenCalledTimes(4)
  unmount()
  window.dispatchEvent(new Event('workdeck:approvals-changed'))
  expect(request).toHaveBeenCalledTimes(4)
})
it('오류와 대기 없음은 구분하고 다시 시도한다', async () => {
  request.mockResolvedValue(response({}, 500))
  render(ui())
  fireEvent.click(await screen.findByRole('button', { name: /조회 실패/ }))
  expect(await screen.findByText(/불러오지 못했습니다/)).toBeVisible()
  request.mockResolvedValue(response({ total: 0, items: [] }))
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
  expect(await screen.findByText(/대기 중인 승인 요청이 없습니다/)).toBeVisible()
})
it('Space 전환 전의 늦은 성공으로 권한 없음 상태를 덮지 않는다', async () => {
  let finish!: (r: unknown) => void
  request
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    .mockResolvedValue(response({}, 403))
  const { rerender } = render(ui())
  expect(screen.getByRole('button', { name: /불러오는 중/ })).toBeInTheDocument()
  rerender(ui('finance', 'b'))
  await waitFor(() => expect(screen.queryByRole('button', { name: /AI 요청 승인/ })).toBeNull())
  await act(async () => finish(response()))
  expect(screen.queryByRole('button', { name: /AI 요청 승인/ })).toBeNull()
})
