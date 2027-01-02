import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { InquiryKnowledge } from '../inquiry-knowledge'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace: jest.fn() }),
  usePathname: () => '/d/inquiry/knowledge',
  useSearchParams: () => new URLSearchParams('tab=gaps'),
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
const GAP_AT = '2026-12-01T03:00:00.000Z'
const item = (o: Record<string, unknown> = {}) => ({
  id: 'i1',
  brandId: null,
  visibility: 'PUBLIC',
  question: '배송 기간',
  answer: '출고 후 2~3일 걸려요.',
  useCount: 0,
  lastUsedAt: null,
  updatedAt: GAP_AT,
  sourceConversationId: null,
  ...o,
})
const gap = (o: Record<string, unknown> = {}) => ({
  conversationId: 'c1',
  brandId: null,
  category: 'other',
  summary: '제주 배송 기간을 묻는 문의',
  createdAt: GAP_AT,
  gapAt: GAP_AT,
  reason: 'FAQ_UNANSWERED',
  missingInfo: [],
  ...o,
})
const pass = (o: Record<string, unknown> = {}) => ({
  kind: 'answer',
  text: '출고 후 3~5일 걸려요.',
  quotes: [{ text: '출고 후 2~3일 걸려요.', itemId: 'i1', itemTitle: '배송 기간', isDraft: false }],
  snapshotHash: 'h1',
  resolveItemIds: ['i1'],
  gapAt: GAP_AT,
  ...o,
})

type Res = ReturnType<typeof json>
let items: ReturnType<typeof item>[] = []
let gaps: ReturnType<typeof gap>[] = []
/** 쓰기 요청(POST·PATCH) 응답을 테스트마다 바꾼다. undefined 면 기본 */
let write: (url: string, body: Record<string, unknown>) => Res | Promise<Res> | undefined
let testResponse: () => Res | Promise<Res>
const fetchMock = jest.fn()

beforeEach(() => {
  items = [item()]
  gaps = [gap()]
  write = () => undefined
  testResponse = () => json(pass())
  toastFn.mockReset()
  toastError.mockReset()
  fetchMock.mockReset()
  global.fetch = fetchMock as unknown as typeof fetch
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method) {
      const body = init.body ? JSON.parse(init.body as string) : {}
      const custom = write(url, body)
      if (custom) return custom
      if (url.endsWith('/test')) return testResponse()
      if (url.endsWith('/topic')) return json({ topic: '제주 배송' })
      if (url.includes('/knowledge/gaps/')) return json({ ok: true })
      // 항목 저장 — 서버처럼 목록에 반영하고 저장된 항목을 돌려준다
      const id = init.method === 'POST' ? 'new1' : url.split('/').pop()!
      const { sourceConversationId = null, visibility, brandId, question, answer } = body
      const saved = item({ id, sourceConversationId, visibility, brandId, question, answer })
      items = [...items.filter((i) => i.id !== id), saved]
      return json({ item: saved }, init.method === 'POST' ? 201 : 200)
    }
    if (url === '/api/d/inquiry/knowledge')
      return json({ items, gapCount: gaps.length, nearLimit: [] })
    if (url === '/api/d/inquiry/brands') return json({ brands: [] })
    if (url.startsWith('/api/d/inquiry/knowledge/gaps?')) return json({ gaps, total: gaps.length })
    return json({ categories: [] })
  })
})

const calls = (suffix: string, method = 'POST') =>
  fetchMock.mock.calls.filter(([u, i]) => String(u).endsWith(suffix) && i?.method === method)
const bodyOf = (suffix: string, method = 'POST', n = 0) =>
  JSON.parse(calls(suffix, method)[n]![1].body)

async function open(name: RegExp = /제주 배송/) {
  render(<InquiryKnowledge />)
  fireEvent.click(await screen.findByRole('button', { name }))
  return screen.findByRole('dialog')
}
const field = (d: HTMLElement, label: string) => within(d).getByLabelText(label) as HTMLInputElement
const type = (d: HTMLElement, label: string, value: string) =>
  fireEvent.change(field(d, label), { target: { value } })
const button = (d: HTMLElement, name: string) => within(d).getByRole('button', { name })
const resolveButton = (d: HTMLElement) =>
  within(d).queryByRole('button', { name: '해결됨으로 처리' })

it('목록은 한 줄 버튼뿐이고 불릿·행 안 버튼이 없다', async () => {
  gaps = [gap({ reason: 'MISSING_INFO', missingInfo: ['납기'] })]
  render(<InquiryKnowledge />)
  const row = await screen.findByRole('button', { name: /제주 배송/ })
  expect(row).toHaveAttribute('aria-haspopup', 'dialog')
  expect(screen.queryByText('납기')).toBeNull()
  expect(screen.queryByRole('button', { name: /지금 지식으로|무시/ })).toBeNull()
})

it('비슷한 항목이 있으면 고치기, 새 항목으로 바꿀 수 있다', async () => {
  const d = await open()
  expect(within(d).getByText('「배송 기간」 고치기')).toBeInTheDocument()
  expect(field(d, '주제').value).toBe('배송 기간')
  expect(button(d, '저장')).toBeDisabled()
  fireEvent.click(button(d, '새 항목으로 추가'))
  expect(within(d).getByText('새 항목 추가')).toBeInTheDocument()
  expect(field(d, '안내 내용').value).toBe('')
})

it('FAQ 답 없음은 비슷한 내부 지식 항목으로 열지 않는다', async () => {
  items = [item({ visibility: 'INTERNAL' })]
  const d = await open()
  expect(within(d).getByText('새 항목 추가')).toBeInTheDocument()
  expect(within(d).getByRole('radio', { name: '공개 FAQ' })).toBeChecked()
})

it('비슷한 항목이 없으면 새 항목 — 요약은 입력칸에 채우지 않는다', async () => {
  items = []
  const d = await open()
  expect(within(d).getByText('새 항목 추가')).toBeInTheDocument()
  expect(field(d, '주제').value).toBe('')
  expect(field(d, '안내 내용').value).toBe('')
  expect(within(d).getByRole('radio', { name: '공개 FAQ' })).toBeChecked()
})

it('안 고쳤으면 gap 테스트, 고쳤으면 draft 테스트(해결 버튼 없음)', async () => {
  const d = await open()
  fireEvent.click(button(d, '테스트'))
  await within(d).findByText('지금 지식으로 답할 수 있어요')
  expect(calls('/gaps/c1/test')).toHaveLength(1)
  expect(resolveButton(d)).toBeInTheDocument()
  type(d, '안내 내용', '출고 후 3~5일 걸려요.')
  expect(within(d).getByText('내용이 바뀌었어요. 다시 테스트해 주세요')).toBeInTheDocument()
  expect(resolveButton(d)).toBeNull()
  fireEvent.click(button(d, '테스트'))
  await within(d).findByText('저장하면 해결할 수 있어요')
  expect(bodyOf('/knowledge/test')).toEqual({
    draft: {
      editingId: 'i1',
      visibility: 'PUBLIC',
      brandId: null,
      question: '배송 기간',
      answer: '출고 후 3~5일 걸려요.',
    },
    conversationId: 'c1',
  })
  expect(resolveButton(d)).toBeNull()
})

it('저장 뒤 패널이 남고 자동 테스트 → 해결 PATCH, 되돌리기', async () => {
  items = []
  const d = await open()
  type(d, '주제', '제주 배송')
  type(d, '안내 내용', ' 출고 후 3~5일 걸려요. ')
  testResponse = () => json(pass({ resolveItemIds: ['new1'] }))
  fireEvent.click(button(d, '저장'))
  await within(d).findByText('지금 지식으로 답할 수 있어요')
  expect(bodyOf('/api/d/inquiry/knowledge')).toMatchObject({
    sourceConversationId: 'c1',
    deferGapResolve: true,
  })
  expect(field(d, '안내 내용').value).toBe('출고 후 3~5일 걸려요.')
  expect(within(d).getByText('「제주 배송」 고치기')).toBeInTheDocument()
  // 다음 저장은 PATCH
  type(d, '안내 내용', '출고 후 4일 걸려요.')
  fireEvent.click(button(d, '저장'))
  await waitFor(() => expect(calls('/gaps/c1/test')).toHaveLength(2))
  expect(calls('/knowledge/new1', 'PATCH')).toHaveLength(1)
  fireEvent.click(await within(d).findByRole('button', { name: '해결됨으로 처리' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(bodyOf('/gaps/c1', 'PATCH')).toEqual({
    handled: true,
    itemId: 'new1',
    gapAt: GAP_AT,
    snapshotHash: 'h1',
  })
  const [msg, opts] = toastFn.mock.calls[0]
  expect(msg).toBe('해결됨으로 처리했어요')
  await opts.action.onClick()
  expect(bodyOf('/gaps/c1', 'PATCH', 1)).toEqual({ handled: false })
})

it('근거 후보가 2개면 Select, 고치던 항목이 기본', async () => {
  items = [item(), item({ id: 'i2', question: '도서 지역', answer: '섬은 따로 안내해요.' })]
  testResponse = () => json(pass({ resolveItemIds: ['i2', 'i1'] }))
  const d = await open()
  fireEvent.click(button(d, '테스트'))
  expect(await within(d).findByRole('combobox', { name: '근거 항목' })).toHaveTextContent(
    '배송 기간'
  )
})

it('근거 후보가 없으면 해결 버튼 없이 안내만', async () => {
  testResponse = () => json(pass({ resolveItemIds: [] }))
  const d = await open()
  fireEvent.click(button(d, '테스트'))
  await within(d).findByText('답은 나왔지만 근거 항목을 못 찾았어요')
  expect(resolveButton(d)).toBeNull()
})

it('테스트 중에 고치면 늦게 온 결과를 버린다', async () => {
  let release!: (r: Res) => void
  testResponse = () => new Promise<Res>((r) => (release = r))
  const d = await open()
  fireEvent.click(button(d, '테스트'))
  await within(d).findByText('테스트하는 중…')
  type(d, '안내 내용', '다른 안내예요.')
  release(json(pass()))
  await waitFor(() => expect(within(d).queryByText('테스트하는 중…')).toBeNull())
  expect(within(d).queryByText('지금 지식으로 답할 수 있어요')).toBeNull()
  expect(resolveButton(d)).toBeNull()
})

it('내부 지식은 테스트 비활성, 새 항목 저장은 바로 해결 — 패널은 남는다', async () => {
  items = []
  write = (url, body) => {
    if (body.visibility === 'INTERNAL') gaps = [] // 서버가 해결로 기록
    return undefined
  }
  const d = await open()
  fireEvent.click(within(d).getByRole('radio', { name: '내부 지식' }))
  expect(button(d, '테스트')).toBeDisabled()
  expect(
    within(d).getByText('내부 지식은 고객 대화창이 쓰지 않아 테스트하지 않아요')
  ).toBeInTheDocument()
  type(d, '주제', '내부 메모')
  type(d, '안내 내용', '직원만 아는 내용')
  fireEvent.click(button(d, '저장'))
  await within(d).findByText('이 질문은 해결됨으로 기록했어요')
  expect(bodyOf('/api/d/inquiry/knowledge')).toMatchObject({ gapAt: GAP_AT })
  expect(bodyOf('/api/d/inquiry/knowledge').deferGapResolve).toBeUndefined()
  expect(within(d).queryByRole('button', { name: '무시' })).toBeNull()
  expect(resolveButton(d)).toBeNull()
  expect(calls('/test')).toHaveLength(0)
  expect(await screen.findByText('AI가 답하지 못한 질문이 없습니다')).toBeInTheDocument()
})

it('확인 필요: 필요 내용을 보이고, 저장 뒤 항목 없이 해결', async () => {
  items = []
  gaps = [gap({ reason: 'MISSING_INFO', missingInfo: ['납기'] })]
  const d = await open()
  expect(within(d).getByText('답장 초안에서 확인이 필요했던 내용')).toBeInTheDocument()
  expect(within(d).getByText('납기')).toBeInTheDocument()
  expect(within(d).getByRole('radio', { name: '내부 지식' })).toBeChecked()
  fireEvent.click(within(d).getByRole('radio', { name: '공개 FAQ' }))
  type(d, '주제', '납기')
  type(d, '안내 내용', '주문 후 안내해요.')
  expect(resolveButton(d)).toBeNull()
  fireEvent.click(button(d, '저장'))
  fireEvent.click(await within(d).findByRole('button', { name: '해결됨으로 처리' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(calls('/gaps/c1/test')).toHaveLength(0)
  expect(bodyOf('/gaps/c1', 'PATCH')).toEqual({ handled: true, gapAt: GAP_AT })
})

it('요약이 없으면 테스트 불가', async () => {
  gaps = [gap({ summary: null })]
  const d = await open(/요약 없음/)
  expect(button(d, '테스트')).toBeDisabled()
  expect(within(d).getByText('요약이 없어 테스트할 수 없어요')).toBeInTheDocument()
  expect(within(d).queryByRole('button', { name: '주제 추천' })).toBeNull()
})

it('주제 추천은 누를 때만 부르고, 적용하면 주제에 넣는다', async () => {
  items = []
  const d = await open()
  expect(calls('/topic')).toHaveLength(0)
  fireEvent.click(button(d, '주제 추천'))
  fireEvent.click(await within(d).findByRole('button', { name: '적용' }))
  expect(field(d, '주제').value).toBe('제주 배송')
})

it.each([
  ['한도·오류', { topic: null }, '지금은 주제를 추천할 수 없어요'],
  [
    '개인정보',
    { topic: null, message: '개인정보가 있어 추천하지 않아요' },
    '개인정보가 있어 추천하지 않아요',
  ],
])('주제를 못 받으면(%s) 한 줄로 알리고 버튼은 남긴다', async (_n, res, text) => {
  items = []
  write = (url) => (url.endsWith('/topic') ? json(res) : undefined)
  const d = await open()
  fireEvent.click(button(d, '주제 추천'))
  await within(d).findByText(text)
  expect(button(d, '주제 추천')).toBeEnabled()
})

it('무시 → PATCH handled·gapAt, 패널 닫힘', async () => {
  write = (url) => {
    if (url.endsWith('/gaps/c1')) gaps = []
    return undefined
  }
  const d = await open()
  fireEvent.click(button(d, '무시'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(bodyOf('/gaps/c1', 'PATCH')).toEqual({ handled: true, gapAt: GAP_AT })
  expect(toastFn.mock.calls[0][0]).toBe('목록에서 뺐어요')
})

it('고친 뒤 닫으면 확인하고, 닫으면 원래 줄로 포커스가 돌아간다', async () => {
  const d = await open()
  type(d, '안내 내용', '바꿈')
  fireEvent.keyDown(d, { key: 'Escape' })
  expect(await screen.findByText('저장하지 않고 닫을까요?')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '닫기' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await waitFor(() => expect(screen.getByRole('button', { name: /제주 배송/ })).toHaveFocus())
})

it('저장이 GAP_STALE 이면 입력을 지키고 새 gapAt 으로 다시 보낸다', async () => {
  items = []
  const next = '2026-12-02T00:00:00.000Z'
  write = (_url, body) => {
    if (body.gapAt !== GAP_AT) return undefined
    gaps = [gap({ gapAt: next })]
    return json(
      { code: 'GAP_STALE', message: '새 질문이 들어와 목록을 새로 고쳤어요', gapAt: next },
      409
    )
  }
  const d = await open()
  fireEvent.click(within(d).getByRole('radio', { name: '내부 지식' }))
  type(d, '주제', '메모')
  type(d, '안내 내용', '내용')
  fireEvent.click(button(d, '저장'))
  await within(d).findByText('새 질문이 들어와 목록을 새로 고쳤어요')
  expect(field(d, '안내 내용').value).toBe('내용')
  fireEvent.click(button(d, '저장'))
  await waitFor(() => expect(calls('/api/d/inquiry/knowledge')).toHaveLength(2))
  expect(bodyOf('/api/d/inquiry/knowledge', 'POST', 1).gapAt).toBe(next)
})

it('새 항목 저장이 네트워크 오류면 목록에서 찾아 그 항목으로 전환한다', async () => {
  items = []
  write = (url, body) => {
    if (url !== '/api/d/inquiry/knowledge') return undefined
    items = [item({ ...body, id: 'made' })]
    return Promise.reject(new Error('offline'))
  }
  const d = await open()
  type(d, '주제', '제주 배송')
  type(d, '안내 내용', '3~5일')
  fireEvent.click(button(d, '저장'))
  await within(d).findByText('「제주 배송」 고치기')
  expect(calls('/api/d/inquiry/knowledge')).toHaveLength(1)
})

it('저장 뒤 새로 고침이 실패해도 패널과 입력이 남는다', async () => {
  const d = await open()
  const base = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
    !init?.method && url === '/api/d/inquiry/knowledge' ? json({}, 500) : base(url, init)
  )
  type(d, '안내 내용', '바뀐 안내예요.')
  fireEvent.click(button(d, '저장'))
  await waitFor(() => expect(calls('/gaps/c1/test')).toHaveLength(1))
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  expect(field(d, '안내 내용').value).toBe('바뀐 안내예요.')
})

it('고친 글이 있으면 무시하기 전에 확인한다', async () => {
  const d = await open()
  type(d, '안내 내용', '바꿈')
  fireEvent.click(button(d, '무시'))
  expect(await screen.findByText('저장하지 않고 무시할까요?')).toBeInTheDocument()
  expect(calls('/gaps/c1', 'PATCH')).toHaveLength(0)
  fireEvent.click(screen.getByRole('button', { name: '무시' }))
  await waitFor(() => expect(calls('/gaps/c1', 'PATCH')).toHaveLength(1))
})

it('2페이지의 하나뿐인 줄이 내부 지식 저장으로 해결되면 1페이지로 간다', async () => {
  items = []
  let saved = false
  write = (url) => {
    if (url === '/api/d/inquiry/knowledge') saved = true
    return undefined
  }
  const base = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const total = saved ? 50 : 51
    if (url.endsWith('gaps?page=2'))
      return json({ gaps: saved ? [] : [gap({ summary: '마지막 행' })], total })
    if (url.endsWith('gaps?page=1'))
      return json({ gaps: [gap({ conversationId: 'first', summary: '첫 행' })], total })
    return base(url, init)
  })
  render(<InquiryKnowledge />)
  fireEvent.click(await screen.findByRole('button', { name: '다음' }))
  fireEvent.click(await screen.findByRole('button', { name: /마지막 행/ }))
  const d = await screen.findByRole('dialog')
  fireEvent.click(within(d).getByRole('radio', { name: '내부 지식' }))
  type(d, '주제', '메모')
  type(d, '안내 내용', '내용')
  fireEvent.click(button(d, '저장'))
  expect(await screen.findByText('첫 행')).toBeInTheDocument()
  expect(screen.getByRole('dialog')).toBeInTheDocument()
})

it('무시가 GAP_STALE 이면 목록에서 밀렸어도 응답의 gapAt 으로 다시 보낸다', async () => {
  const next = '2026-12-02T00:00:00.000Z'
  write = (url, body) => {
    if (!url.endsWith('/gaps/c1') || body.gapAt !== GAP_AT) return undefined
    gaps = [] // 현재 페이지 새로 고침에는 없다
    return json({ code: 'GAP_STALE', message: '새 질문', gapAt: next }, 409)
  }
  const d = await open()
  fireEvent.click(button(d, '무시'))
  await waitFor(() => expect(toastError).toHaveBeenCalledWith('새 질문'))
  await waitFor(() => expect(button(d, '무시')).toBeEnabled())
  fireEvent.click(button(d, '무시'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(bodyOf('/gaps/c1', 'PATCH', 1).gapAt).toBe(next)
})

it.each(['무시', '저장'])('%s 가 GAP_STALE(gapAt null)이면 닫고 알린다', async (action) => {
  items = []
  write = (url) => {
    if (url.endsWith('/test') || url.endsWith('/topic')) return undefined
    gaps = []
    return json({ code: 'GAP_STALE', message: '새 질문', gapAt: null }, 409)
  }
  const d = await open()
  if (action === '저장') {
    fireEvent.click(within(d).getByRole('radio', { name: '내부 지식' }))
    type(d, '주제', '메모')
    type(d, '안내 내용', '내용')
  }
  fireEvent.click(button(d, action))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(toastFn).toHaveBeenCalledWith('이미 처리된 질문이에요')
  expect(toastError).not.toHaveBeenCalled()
})

it('연락처 확인(422) 뒤 체크하면 confirmContacts 로 다시 보낸다', async () => {
  write = (url, body) =>
    url === '/api/d/inquiry/knowledge/i1' && !body.confirmContacts
      ? json({ code: 'CONTACTS_CONFIRM', contacts: ['a@x.kr'] }, 422)
      : undefined
  const d = await open()
  type(d, '안내 내용', '메일 a@x.kr')
  fireEvent.click(button(d, '저장'))
  fireEvent.click(await within(d).findByRole('checkbox'))
  fireEvent.click(button(d, '저장'))
  await waitFor(() => expect(calls('/knowledge/i1', 'PATCH')).toHaveLength(2))
  expect(bodyOf('/knowledge/i1', 'PATCH', 1).confirmContacts).toBe(true)
})

it('해결 PATCH 가 409 면 gap 테스트를 다시 돌린다', async () => {
  write = (url) => (url.endsWith('/gaps/c1') ? json({ message: '바뀌었어요' }, 409) : undefined)
  const d = await open()
  fireEvent.click(button(d, '테스트'))
  fireEvent.click(await within(d).findByRole('button', { name: '해결됨으로 처리' }))
  await waitFor(() => expect(calls('/gaps/c1/test')).toHaveLength(2))
  expect(toastError).toHaveBeenCalledWith('바뀌었어요')
})

it('FAQ 답 없음에서 공개 항목을 고칠 때는 내부 지식으로 못 바꾼다 — 새 항목은 가능', async () => {
  const d = await open()
  const internal = () => within(d).getByRole('radio', { name: '내부 지식' })
  expect(internal()).toBeDisabled()
  expect(within(d).getByText('FAQ로 답하지 못한 질문은 공개 FAQ로만 해결돼요')).toBeInTheDocument()
  fireEvent.click(button(d, '새 항목으로 추가'))
  expect(internal()).toBeEnabled()
  expect(within(d).queryByText('FAQ로 답하지 못한 질문은 공개 FAQ로만 해결돼요')).toBeNull()
})

it('대상을 바꾸면 저장 뒤 해결 버튼이 사라진다', async () => {
  gaps = [gap({ reason: 'MISSING_INFO', missingInfo: ['납기'] })]
  const d = await open()
  type(d, '안내 내용', '바뀐 안내예요.')
  fireEvent.click(button(d, '저장'))
  await within(d).findByRole('button', { name: '해결됨으로 처리' })
  fireEvent.click(button(d, '새 항목으로 추가'))
  expect(resolveButton(d)).toBeNull()
})

it('네트워크 오류 뒤 글을 고쳐 다시 저장해도 항목을 또 만들지 않는다', async () => {
  items = []
  let online = true
  write = (url, body) => {
    if (url !== '/api/d/inquiry/knowledge') return undefined
    items = [item({ ...body, id: 'made' })]
    online = false
    return Promise.reject(new Error('offline'))
  }
  const base = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
    !online && !init?.method && url === '/api/d/inquiry/knowledge' ? json({}, 500) : base(url, init)
  )
  const d = await open()
  type(d, '주제', '제주 배송')
  type(d, '안내 내용', '3~5일')
  fireEvent.click(button(d, '저장'))
  await within(d).findByText('네트워크 연결을 확인한 뒤 다시 시도해 주세요.')
  online = true
  type(d, '안내 내용', '4~6일')
  fireEvent.click(button(d, '저장'))
  await waitFor(() => expect(calls('/knowledge/made', 'PATCH')).toHaveLength(1))
  expect(bodyOf('/knowledge/made', 'PATCH').answer).toBe('4~6일')
  expect(calls('/api/d/inquiry/knowledge')).toHaveLength(1)
})
