import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { InquiryKnowledge } from '../inquiry-knowledge'
import { KNOWLEDGE_ANSWER_TEMPLATE } from '@/lib/inquiry/knowledge-text'

let mockTab = 'items'
jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace: jest.fn() }),
  usePathname: () => '/d/inquiry/knowledge',
  useSearchParams: () => new URLSearchParams(`tab=${mockTab}`),
}))
const toastFn = jest.fn()
const toastError = jest.fn()
jest.mock('sonner', () => {
  const t = Object.assign((...a: unknown[]) => toastFn(...a), {
    success: jest.fn(),
    error: (...a: unknown[]) => toastError(...a),
  })
  return { toast: t }
})

const json = (body: unknown, status = 200) => ({ status, ok: status < 300, json: async () => body })
const item = (o: Record<string, unknown> = {}) => ({
  id: 'i1',
  brandId: null,
  visibility: 'PUBLIC',
  question: '배송 기간',
  answer: '출고 후 2~3일 걸려요.',
  useCount: 0,
  lastUsedAt: null,
  updatedAt: '2026-12-01T03:00:00Z',
  sourceConversationId: null,
  resolvedGapCount: 0,
  ...o,
})
const pass = (o: Record<string, unknown> = {}) => ({
  kind: 'answer',
  text: '출고 후 3~5일 걸려요.',
  quotes: [{ text: '출고 후 2~3일 걸려요.', itemId: 'i1', itemTitle: '배송 기간', isDraft: false }],
  snapshotHash: 'h1',
  ...o,
})
const handoff = (detail: string, o: Record<string, unknown> = {}) => ({
  kind: 'handoff',
  reason: 'unknown',
  detail,
  candidateItemIds: [],
  snapshotHash: 'h1',
  ...o,
})

let items: unknown[] = []
let brands: unknown[] = []
let testResponse: () => ReturnType<typeof json>
const fetchMock = jest.fn()
beforeEach(() => {
  mockTab = 'items'
  items = [item()]
  brands = []
  testResponse = () => json(pass())
  toastFn.mockReset()
  toastError.mockReset()
  fetchMock.mockReset()
  global.fetch = fetchMock as unknown as typeof fetch
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/test')) return testResponse()
    if (url === '/api/d/inquiry/knowledge' && !init?.method)
      return json({ items, gapCount: 0, nearLimit: [] })
    if (url === '/api/d/inquiry/brands') return json({ brands })
    return json({ ok: true })
  })
})

const calls = (suffix: string, method = 'POST') =>
  fetchMock.mock.calls.filter(([u, i]) => String(u).endsWith(suffix) && i?.method === method)

async function openNew() {
  render(<InquiryKnowledge />)
  fireEvent.click(await screen.findByRole('button', { name: /항목 추가/ }))
  return screen.findByRole('dialog')
}
const type = (dialog: HTMLElement, label: string, value: string) =>
  fireEvent.change(within(dialog).getByLabelText(label), { target: { value } })
const testButton = (dialog: HTMLElement) =>
  within(dialog).getByRole('button', { name: /^(테스트하기|다시 테스트)$/ })
function fill(dialog: HTMLElement) {
  type(dialog, '주제', '배송 기간')
  type(dialog, '안내 내용', '출고 후 2~3일 걸려요.')
  type(dialog, '테스트 질문', '배송 얼마나 걸려요?')
}

describe('편집 창', () => {
  it('목록 머리·검색과 편집 창 라벨이 주제·안내 내용', async () => {
    const dialog = await openNew()
    expect(within(dialog).getByLabelText('주제')).toHaveAccessibleDescription(
      '고객이 묻는 주제 하나. 예: 배송 기간'
    )
    expect(within(dialog).getByLabelText('안내 내용')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('주제·안내 내용 검색')).toBeInTheDocument()
  })

  it('작성 도움말은 접혀 있고 펼치면 규칙이 보인다', async () => {
    const dialog = await openNew()
    expect(within(dialog).queryByText(/한 문장에 사실 하나/)).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: '작성 도움말' }))
    expect(within(dialog).getByText(/한 문장에 사실 하나만 담고/)).toBeInTheDocument()
  })

  it('틀 넣기: 빈 칸이면 틀, 첫 자리표시자를 선택하고 저장·테스트를 막는다', async () => {
    const dialog = await openNew()
    fill(dialog)
    type(dialog, '안내 내용', '  ')
    fireEvent.click(within(dialog).getByRole('button', { name: '틀 넣기' }))
    const area = within(dialog).getByLabelText('안내 내용') as HTMLTextAreaElement
    expect(area.value).toBe(KNOWLEDGE_ANSWER_TEMPLATE)
    expect(area.value.slice(area.selectionStart, area.selectionEnd)).toBe('<핵심 사실>')
    expect(within(dialog).getByRole('button', { name: '저장' })).toBeDisabled()
    expect(testButton(dialog)).toBeDisabled()
    expect(within(dialog).getByText(/자리를 채워 주세요/)).toBeInTheDocument()
  })

  it('틀 넣기: 내용이 있으면 빈 줄 뒤에 덧붙인다', async () => {
    const dialog = await openNew()
    type(dialog, '안내 내용', '기존 안내\n')
    fireEvent.click(within(dialog).getByRole('button', { name: '틀 넣기' }))
    expect((within(dialog).getByLabelText('안내 내용') as HTMLTextAreaElement).value).toBe(
      `기존 안내\n\n${KNOWLEDGE_ANSWER_TEMPLATE}`
    )
  })

  it('내부 항목이면 테스트 버튼이 꺼지고 이유를 보인다', async () => {
    const dialog = await openNew()
    fill(dialog)
    expect(testButton(dialog)).toBeEnabled()
    fireEvent.click(within(dialog).getByRole('radio', { name: '내부 지식' }))
    expect(testButton(dialog)).toBeDisabled()
    expect(
      within(dialog).getByText('내부 항목은 고객 대화창이 쓰지 않아 테스트하지 않아요')
    ).toBeInTheDocument()
  })

  it('결과를 보인 뒤 입력이 바뀌면 오래됨으로 표시한다', async () => {
    testResponse = () => json({ ...pass(), contactNotice: true })
    const dialog = await openNew()
    fill(dialog)
    fireEvent.click(testButton(dialog))
    expect(await within(dialog).findByText('자동으로 답해요')).toBeInTheDocument()
    expect(within(dialog).getByText('다른 항목이 답했어요')).toBeInTheDocument()
    expect(within(dialog).getByText(/저장할 때 회사 대표 연락처인지/)).toBeInTheDocument()
    expect(JSON.parse(calls('/knowledge/test')[0][1].body)).toEqual({
      draft: {
        visibility: 'PUBLIC',
        brandId: null,
        question: '배송 기간',
        answer: '출고 후 2~3일 걸려요.',
      },
      question: '배송 얼마나 걸려요?',
      scopeBrandId: null,
    })
    const stale = '내용이 바뀌었어요. 다시 테스트해 주세요'
    expect(within(dialog).queryByText(stale)).toBeNull()
    type(dialog, '안내 내용', '다른 안내예요.')
    expect(within(dialog).getByText(stale)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '다시 테스트' })).toBeEnabled()
  })

  it('테스트 범위·구분을 바꿔도 결과가 오래됨', async () => {
    brands = [{ id: 'b1', name: '미닝랩' }]
    const dialog = await openNew()
    fill(dialog)
    fireEvent.click(testButton(dialog))
    await within(dialog).findByText('자동으로 답해요')
    const stale = '내용이 바뀌었어요. 다시 테스트해 주세요'
    fireEvent.click(within(dialog).getByRole('combobox', { name: '테스트 범위' }))
    fireEvent.click(await screen.findByRole('option', { name: '미닝랩' }))
    expect(within(dialog).getByText(stale)).toBeInTheDocument()
    fireEvent.click(testButton(dialog))
    await waitFor(() => expect(within(dialog).queryByText(stale)).toBeNull())
    fireEvent.click(within(dialog).getByRole('radio', { name: '내부 지식' }))
    expect(within(dialog).getByText(stale)).toBeInTheDocument()
  })

  it('담당자 연결은 사유·고칠 방법, 429 는 요청 제한 문구', async () => {
    testResponse = () => json(handoff('answer_promise_word', { word: '재고', modelPromise: true }))
    const dialog = await openNew()
    fill(dialog)
    fireEvent.click(testButton(dialog))
    expect(
      await within(dialog).findByText('답에 「재고」이(가) 들어 있어 담당자에게 넘겨요')
    ).toBeInTheDocument()
    expect(within(dialog).getByText('AI가 약속이 필요한 질문으로 봤어요')).toBeInTheDocument()
    testResponse = () => json({ kind: 'error', code: 'rate_limited_minute' }, 429)
    fireEvent.click(testButton(dialog))
    expect(
      await within(dialog).findByText('테스트를 너무 자주 했어요. 1분 뒤 다시 해 주세요')
    ).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '다시 테스트' })).toBeEnabled()
  })

  it('해결한 질문 건수를 머리에 보인다', async () => {
    items = [item({ resolvedGapCount: 3 })]
    render(<InquiryKnowledge />)
    fireEvent.click((await screen.findAllByText('배송 기간'))[0])
    expect(
      within(await screen.findByRole('dialog')).getByText(/해결한 질문 3건/)
    ).toBeInTheDocument()
  })
})
