import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { InquiryKnowledge } from '../inquiry-knowledge'

let mockTab = 'items'
jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace: jest.fn() }),
  usePathname: () => '/d/inquiry/knowledge',
  useSearchParams: () => new URLSearchParams(`tab=${mockTab}`),
}))
const toastFn = jest.fn()
jest.mock('sonner', () => {
  const t = Object.assign((...a: unknown[]) => toastFn(...a), {
    success: jest.fn(),
    error: jest.fn(),
  })
  return { toast: t }
})

const json = (body: unknown, status = 200) => ({ status, ok: status < 300, json: async () => body })
const item = (o: Record<string, unknown>) => ({
  id: 'i1',
  brandId: null,
  visibility: 'PUBLIC',
  question: '배송은 얼마나 걸리나요?',
  answer: '2~3일 걸립니다.',
  useCount: 7,
  lastUsedAt: '2026-12-01T03:00:00Z',
  updatedAt: '2026-12-01T03:00:00Z',
  sourceConversationId: null,
  ...o,
})
const gap = (o: Record<string, unknown>) => ({
  conversationId: 'c1',
  brandId: null,
  category: 'other',
  summary: '환불 기간을 묻는 고객',
  createdAt: '2026-12-01T03:00:00Z',
  gapAt: '2026-12-01T03:00:00.000Z',
  reason: 'FAQ_UNANSWERED',
  missingInfo: [],
  ...o,
})

let items: unknown[] = []
let gaps: unknown[] = []
const fetchMock = jest.fn()
beforeEach(() => {
  mockTab = 'items'
  items = []
  gaps = []
  toastFn.mockReset()
  fetchMock.mockReset()
  global.fetch = fetchMock as unknown as typeof fetch
  fetchMock.mockImplementation(async (url: string) => {
    if (url === '/api/d/inquiry/knowledge')
      return json({ items, gapCount: gaps.length, nearLimit: [] })
    if (url === '/api/d/inquiry/brands') return json({ brands: [{ id: 'b1', name: '미닝랩' }] })
    if (url.startsWith('/api/d/inquiry/knowledge/gaps?')) return json({ gaps, total: gaps.length })
    return json({ ok: true })
  })
})

it('항목 0개면 빈 상태와 [첫 FAQ 추가]를 보인다', async () => {
  render(<InquiryKnowledge />)
  expect(await screen.findByText('아직 응대 지식이 없습니다')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /첫 FAQ 추가/ })).toBeInTheDocument()
})

it('구분을 내부 지식으로 거르면 공개 행이 숨고 내부 행 사용 칸은 —', async () => {
  items = [
    item({}),
    item({
      id: 'i2',
      visibility: 'INTERNAL',
      question: '내부 단가표',
      useCount: 0,
      lastUsedAt: null,
    }),
  ]
  render(<InquiryKnowledge />)
  await screen.findAllByText('배송은 얼마나 걸리나요?')
  fireEvent.click(screen.getByRole('combobox', { name: '구분 필터' }))
  fireEvent.click(await screen.findByRole('option', { name: '내부 지식' }))
  expect(screen.queryAllByText('배송은 얼마나 걸리나요?')).toHaveLength(0)
  const row = screen
    .getAllByText('내부 단가표')
    .find((e) => e.closest('tr'))!
    .closest('tr')!
  expect(within(row).getAllByText('—')).toHaveLength(2)
})

/** 줄을 눌러 오른쪽 패널을 연다 */
const openRow = async (name: RegExp = /환불 기간/) =>
  fireEvent.click(await screen.findByRole('button', { name }))

describe('답 못한 질문 — 페이지·건수', () => {
  it('2페이지의 마지막 행을 무시하면 1페이지로 돌아가고 전체 건수를 다시 읽는다', async () => {
    mockTab = 'gaps'
    let total = 51
    let handled = false
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        handled = true
        total = 50
        return json({ ok: true })
      }
      if (url === '/api/d/inquiry/knowledge') return json({ items, gapCount: total, nearLimit: [] })
      if (url === '/api/d/inquiry/brands') return json({ brands: [] })
      if (url.startsWith('/api/d/inquiry/knowledge/gaps?page=2'))
        return json({
          gaps: handled ? [] : [gap({ conversationId: 'last', summary: '마지막 행' })],
          total,
        })
      if (url.startsWith('/api/d/inquiry/knowledge/gaps?page=1'))
        return json({ gaps: [gap({ conversationId: 'first', summary: '첫 행' })], total })
      return json({ categories: [] })
    })
    render(<InquiryKnowledge />)
    fireEvent.click(await screen.findByRole('button', { name: '다음' }))
    await openRow(/마지막 행/)
    fireEvent.click(screen.getByRole('button', { name: '무시' }))
    expect(await screen.findByText('첫 행')).toBeInTheDocument()
    expect(await screen.findByText('답 못한 질문 (50)')).toBeInTheDocument()
  })
})

it('2,000자를 넘는 기존 항목은 열리고 저장이 막힌다', async () => {
  items = [item({ answer: 'ㄱ'.repeat(2001) })]
  render(<InquiryKnowledge />)
  fireEvent.click((await screen.findAllByText('배송은 얼마나 걸리나요?'))[0])
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText(/2,000자를 넘었습니다/)).toBeInTheDocument()
  expect(within(dialog).getByRole('button', { name: '저장' })).toBeDisabled()
})

it('공개 FAQ 합계 줄을 보이고 내부 지식이면 숨긴다', async () => {
  items = [item({})]
  render(<InquiryKnowledge />)
  fireEvent.click((await screen.findAllByText('배송은 얼마나 걸리나요?'))[0])
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText(/모든 브랜드 공통 공개 FAQ .* \/ 10,000자/)).toBeInTheDocument()
  fireEvent.click(within(dialog).getByRole('radio', { name: '내부 지식' }))
  expect(within(dialog).queryByText(/10,000자/)).toBeNull()
})

it('422 확인 후 답변을 고치면 확인이 풀려 confirmContacts 없이 재요청한다', async () => {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === '/api/d/inquiry/knowledge' && init?.method === 'POST')
      return json({ code: 'CONTACTS_CONFIRM', contacts: ['a@x.kr'] }, 422)
    if (url === '/api/d/inquiry/knowledge') return json({ items, gapCount: 0, nearLimit: [] })
    return json({ brands: [] })
  })
  render(<InquiryKnowledge />)
  fireEvent.click(await screen.findByRole('button', { name: /첫 FAQ 추가/ }))
  const dialog = await screen.findByRole('dialog')
  fireEvent.change(within(dialog).getByLabelText('주제'), { target: { value: '문의처는?' } })
  fireEvent.change(within(dialog).getByLabelText('안내 내용'), { target: { value: '메일 a@x.kr' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }))
  fireEvent.click(await within(dialog).findByRole('checkbox'))
  fireEvent.change(within(dialog).getByLabelText('안내 내용'), {
    target: { value: '메일 a@x.kr 또는 b@x.kr' },
  })
  expect(within(dialog).queryByRole('checkbox')).toBeNull()
  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }))
  await waitFor(() => {
    const posts = fetchMock.mock.calls.filter(([, i]) => i?.method === 'POST')
    expect(posts).toHaveLength(2)
    expect(JSON.parse(posts[1][1].body).confirmContacts).toBeUndefined()
  })
})

it('편집 창 입력 후 취소하면 저장하지 않고 닫을까요? 확인창', async () => {
  render(<InquiryKnowledge />)
  fireEvent.click(await screen.findByRole('button', { name: /첫 FAQ 추가/ }))
  const dialog = await screen.findByRole('dialog')
  fireEvent.change(within(dialog).getByLabelText('주제'), { target: { value: '뭐' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '취소' }))
  expect(await screen.findByText('저장하지 않고 닫을까요?')).toBeInTheDocument()
})

it('구분 설명은 ⓘ 버튼을 누르면 보인다', async () => {
  render(<InquiryKnowledge />)
  fireEvent.click(await screen.findByRole('button', { name: /첫 FAQ 추가/ }))
  fireEvent.click(await screen.findByRole('button', { name: '내부 지식 설명' }))
  expect(
    (await screen.findAllByText('고객에게 직접 보이지 않고, 직원이 보낼 답장 초안에만 씁니다'))
      .length
  ).toBeGreaterThan(0)
})
