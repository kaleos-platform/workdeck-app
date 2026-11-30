import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { InquiryDraftPanel, type DraftConversation } from '../inquiry-draft-panel'

jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))

const res = (status: number, body: unknown) => ({
  status,
  ok: status < 300,
  json: async () => body,
})
const fetchMock = jest.fn()

const base: DraftConversation = {
  id: 'c1',
  status: 'DRAFT_READY',
  category: 'quote',
  summary: '견적 문의',
  resolvedNote: null,
  triageState: 'DONE',
  sendState: 'IDLE',
  brand: { id: 'b1', name: '미닝랩' },
  messages: [],
  latestDraft: {
    id: 'd1',
    bodyText: '안녕하세요. 납기는 3일입니다.',
    missingInfo: ['납기 3일'],
    priorRefsCount: 2,
    action: { status: 'PENDING', error: null },
  },
  requiresWebReview: true,
  activeCategories: [{ key: 'quote', label: '견적' }],
}

beforeEach(() => {
  fetchMock.mockReset()
  global.fetch = fetchMock as unknown as typeof fetch
})

it('경고가 있으면 발송 확인창에 경고를 다시 보여 준다', async () => {
  render(<InquiryDraftPanel c={base} recipient="a@b.com" onChanged={jest.fn()} />)
  expect(screen.getByText('이전 문의 2건 참고')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '발송' }))
  const dialog = await screen.findByRole('alertdialog')
  expect(dialog.textContent).toContain('확인이 필요한 내용이 있습니다')
  expect(dialog.textContent).toContain('납기 3일')
})

it('Slack 에서 이미 승인되어 409 면 안내를 보여 준다', async () => {
  const onChanged = jest.fn()
  fetchMock.mockResolvedValueOnce(res(409, { message: 'Slack에서 이미 승인되었거나 처리 중' }))
  render(<InquiryDraftPanel c={base} recipient="a@b.com" onChanged={onChanged} />)
  fireEvent.click(screen.getByRole('button', { name: '발송' }))
  fireEvent.click(await screen.findByRole('button', { name: '보내기' }))
  await waitFor(() =>
    expect(screen.getAllByText('Slack에서 이미 승인됨').length).toBeGreaterThan(0)
  )
  expect(onChanged).toHaveBeenCalled()
})
