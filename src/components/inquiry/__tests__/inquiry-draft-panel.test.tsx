import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SLACK_ALREADY_APPROVED } from '@/lib/inquiry/slack-approved'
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
  spamReason: null,
  replyTemplate: { templateMd: '안녕하세요.', signatureMd: '미닝랩 드림' },
  recipientMasked: 'k***@gmail.com',
}

beforeEach(() => {
  fetchMock.mockReset()
  global.fetch = fetchMock as unknown as typeof fetch
})

it('경고가 있으면 발송 확인창에 경고를 다시 보여 준다', async () => {
  render(<InquiryDraftPanel c={base} onChanged={jest.fn()} />)
  expect(screen.getByText('이전 문의 2건 참고')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '발송' }))
  const dialog = await screen.findByRole('alertdialog')
  expect(dialog.textContent).toContain('확인이 필요한 내용이 있습니다')
  expect(dialog.textContent).toContain('납기 3일')
})

it('Slack 에서 이미 승인되어 409 면 안내를 보여 준다', async () => {
  const onChanged = jest.fn()
  fetchMock.mockResolvedValueOnce(res(409, { message: SLACK_ALREADY_APPROVED }))
  render(<InquiryDraftPanel c={base} onChanged={onChanged} />)
  fireEvent.click(screen.getByRole('button', { name: '발송' }))
  fireEvent.click(await screen.findByRole('button', { name: '보내기' }))
  await waitFor(() =>
    expect(screen.getAllByText('Slack에서 이미 승인됨').length).toBeGreaterThan(0)
  )
  expect(onChanged).toHaveBeenCalled()
})

it('그 밖의 409 는 일반 제목과 서버 메시지를 보여 준다(Slack 승인으로 단정하지 않음)', async () => {
  fetchMock.mockResolvedValueOnce(
    res(409, { message: '이미 발송 중이거나 결과 확인이 필요한 문의입니다' })
  )
  render(<InquiryDraftPanel c={base} onChanged={jest.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: '발송' }))
  fireEvent.click(await screen.findByRole('button', { name: '보내기' }))
  await waitFor(() => expect(screen.getByText('처리할 수 없는 상태입니다')).toBeTruthy())
  expect(screen.getByText('이미 발송 중이거나 결과 확인이 필요한 문의입니다')).toBeTruthy()
  expect(screen.queryByText('Slack에서 이미 승인됨')).toBeNull()
})

it('만료된 초안은 안내만 보이고 편집·발송은 잠기지 않는다', () => {
  const expired = {
    ...base,
    latestDraft: { ...base.latestDraft!, action: { status: 'EXPIRED', error: null } },
  }
  render(<InquiryDraftPanel c={expired} onChanged={jest.fn()} />)
  expect(screen.getByText('초안이 만료되었습니다')).toBeTruthy()
  expect((screen.getByLabelText('답장 내용') as HTMLTextAreaElement).disabled).toBe(false)
  expect((screen.getByRole('button', { name: '발송' }) as HTMLButtonElement).disabled).toBe(false)
})

it('AI 초안이 없으면 템플릿 + 빈 줄 + 서명으로 시작하고 마스킹된 수신자를 보여 준다', () => {
  render(<InquiryDraftPanel c={{ ...base, latestDraft: null }} onChanged={jest.fn()} />)
  expect((screen.getByLabelText('답장 내용') as HTMLTextAreaElement).value).toBe(
    '안녕하세요.\n\n미닝랩 드림'
  )
  expect(screen.getByText('미닝랩 · k***@gmail.com 에게 발송')).toBeTruthy()
})
