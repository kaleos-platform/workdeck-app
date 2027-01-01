import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { toast } from 'sonner'
import { ApprovalList } from '../approval-list'

jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn(), info: jest.fn() } }))

const action = {
  id: 'act-1',
  spaceId: 'sp-1',
  deckKey: 'meta-ads',
  actionType: 'meta.campaign.update',
  payload: { name: '<script>alert(1)</script>', dailyBudget: 50000 },
  summary: '캠페인 예산 변경',
  beforeState: null,
  source: 'MCP',
  actorType: 'agent',
  actorId: 'a',
  requesterUserId: null,
  actorLabel: '에이전트 에밀리',
  spendKrw: 50000,
  requiredRole: 'OWNER',
  status: 'PENDING',
  expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  decidedBy: null,
  decidedAt: null,
  executedAt: null,
  result: null,
  error: null,
  createdAt: '2026-10-14T00:00:00Z',
  updatedAt: '2026-10-14T00:00:00Z',
}

const res = (status: number, body: unknown) => {
  const r = { status, ok: status < 300, json: async () => body }
  return { ...r, clone: () => r }
}
function mockList(role: string, overrides: Partial<typeof action> = {}) {
  global.fetch = jest
    .fn()
    .mockResolvedValue(
      res(200, { actions: [{ ...action, ...overrides }], role })
    ) as unknown as typeof fetch
}

beforeEach(() => {
  jest.clearAllMocks()
  mockList('OWNER')
})

it('상세 시트에 실제 파라미터를 텍스트로 보여준다(HTML로 해석하지 않음)', async () => {
  render(<ApprovalList />)
  fireEvent.click(await screen.findByText('캠페인 예산 변경'))

  expect(await screen.findByText('<script>alert(1)</script>')).toBeInTheDocument()
  expect(document.querySelector('script')).toBeNull()
  expect(screen.getByText('50,000원')).toBeInTheDocument()
  expect(screen.getByText('OWNER')).toBeInTheDocument()
})

it('OWNER가 필요한 액션은 ADMIN에게 승인 버튼을 막고 "OWNER 승인 필요"를 보여준다(거부는 가능)', async () => {
  mockList('ADMIN')
  render(<ApprovalList />)
  fireEvent.click(await screen.findByText('캠페인 예산 변경'))

  expect(await screen.findByText(/OWNER 승인 필요/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '승인' })).toBeDisabled()
  expect(screen.getByRole('button', { name: '거부' })).toBeEnabled()
})

it('PATCH 403이면 서버가 준 사유를 그대로 보여준다', async () => {
  mockList('ADMIN', { requiredRole: 'ADMIN' })
  render(<ApprovalList />)
  fireEvent.click(await screen.findByText('캠페인 예산 변경'))
  const message = '지출 제안은 OWNER(회사 대표 계정)만 승인할 수 있습니다.'
  ;(global.fetch as jest.Mock).mockResolvedValueOnce(
    res(403, { outcome: { ok: false, status: 'FORBIDDEN', message } })
  )
  fireEvent.click(await screen.findByRole('button', { name: '승인' }))

  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message))
})

it('목록 조회가 실패하면 "대기 없음" 대신 오류와 다시 시도를 보여준다', async () => {
  let listCalls = 0
  global.fetch = jest.fn(async (url: string) =>
    String(url).startsWith('/api/agent/actions?') && listCalls++ === 0
      ? res(503, {})
      : res(200, { actions: [action], role: 'OWNER' })
  ) as unknown as typeof fetch
  render(<ApprovalList />)

  expect(await screen.findByText(/목록을 불러오지 못했습니다/)).toBeInTheDocument()
  expect(screen.queryByText('승인 대기 중인 액션이 없습니다')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
  expect(await screen.findByText('캠페인 예산 변경')).toBeInTheDocument()
})

it('네트워크 오류도 "대기 없음"으로 보이지 않는다', async () => {
  global.fetch = jest
    .fn()
    .mockRejectedValue(new TypeError('fetch failed')) as unknown as typeof fetch
  render(<ApprovalList />)

  expect(await screen.findByText(/목록을 불러오지 못했습니다/)).toBeInTheDocument()
  expect(screen.queryByText('승인 대기 중인 액션이 없습니다')).toBeNull()
})

it('헤더 링크로 들어오면 현재 대기 중인 요청의 상세를 한 번 연다', async () => {
  mockList('MEMBER')
  window.history.replaceState(null, '', '/approvals?actionId=act-1')
  render(
    <TooltipProvider>
      <ApprovalList initialActionId="act-1" />
    </TooltipProvider>
  )
  expect(await screen.findByRole('dialog')).toHaveTextContent('캠페인 예산 변경')
  expect(window.location.search).toBe('')
  expect(screen.getByRole('button', { name: '승인' })).toBeDisabled()
})

it('이전 Space 또는 처리된 요청을 별도로 조회하지 않는다', async () => {
  mockList('ADMIN')
  render(<ApprovalList initialActionId="other" />)
  expect(await screen.findByText('현재 대기 목록에서 요청을 찾을 수 없습니다')).toBeVisible()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(global.fetch).not.toHaveBeenCalledWith(expect.stringContaining('/actions/other'))
})
