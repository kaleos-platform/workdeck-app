import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PublicInquiryChat } from '../public-inquiry-chat'
import type { PublicInquiryForm } from '@/lib/inquiry/public-form'

const res = (status: number, body: unknown) => ({
  status,
  ok: status < 300,
  json: async () => body,
})
const fetchMock = jest.fn()

const form: PublicInquiryForm = {
  uuid: 'f1',
  name: '문의',
  brand: { name: '에이엠엘', logoUrl: null },
  fields: {
    phone: { enabled: false, required: false },
    company: { enabled: false, required: false },
    questions: [],
  },
  hasPublicFaq: true,
  retentionMonths: 3,
  chat: {
    enabled: true,
    greeting: '안녕하세요, 에이엠엘입니다.',
    chips: [{ label: '협업 문의', categoryKey: null }],
    fallbackContact: null,
  },
  requiredInfo: [],
  consentItems: ['이름', '이메일', '문의 내용(대화 포함)'],
}

function setup() {
  return render(<PublicInquiryChat form={form} token="tok" embed={false} />)
}
const type = (label: string, value: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
  fireEvent.click(screen.getByRole('button', { name: '보내기' }))
}

beforeEach(() => {
  fetchMock.mockReset()
  global.fetch = fetchMock as unknown as typeof fetch
  Element.prototype.scrollIntoView = jest.fn()
})

it('첫 화면에 인사말·칩·고지 두 줄', () => {
  setup()
  expect(screen.getByText('안녕하세요, 에이엠엘입니다.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '협업 문의' })).toBeInTheDocument()
  expect(screen.getByText('개인정보(전화번호 등)는 아직 적지 말아 주세요')).toBeInTheDocument()
  expect(screen.getByText('자동 답변을 위해 질문이 AI로 처리돼요')).toBeInTheDocument()
})

it('FAQ 답변 아래에 자동 답변 표시', async () => {
  fetchMock.mockResolvedValue(res(200, { kind: 'answer', text: '2주 걸려요', sig: 's' }))
  setup()
  type('메시지 입력', '납기가 어떻게 되나요')
  expect(await screen.findByText('2주 걸려요')).toBeInTheDocument()
  expect(screen.getByText('자동 답변 · 틀릴 수 있어요')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '해결됐어요' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '문의 남기기' })).toBeInTheDocument()
})

it('intake → 수집 → 동의 카드(보관 3개월) → 접수 완료에 마스킹 이메일', async () => {
  fetchMock.mockImplementation(async (url: string) => {
    if (url.endsWith('/answer')) return res(200, { kind: 'intake', reason: 'promise' })
    if (url.endsWith('/submissions')) return res(201, { ok: true })
    return res(204, {})
  })
  setup()
  type('메시지 입력', '단가 알려주세요')
  await screen.findByText('성함을 알려 주세요')
  type('메시지 입력', '홍길동')
  type('메시지 입력', 'hong@example.com')
  fireEvent.click(await screen.findByRole('button', { name: '이대로 접수하기' }))
  expect(screen.getByText(/3개월/)).toBeInTheDocument()
  expect(screen.getByText(/문의 내용\(대화 포함\)/)).toBeInTheDocument()
  fireEvent.click(screen.getByLabelText(/동의합니다/))
  fireEvent.click(screen.getByRole('button', { name: '동의하고 접수하기' }))
  expect(await screen.findByText(/h\*\*\*@example\.com/)).toBeInTheDocument()
  const sub = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/submissions'))!
  expect(JSON.parse(sub[1].body)).toMatchObject({
    body: '단가 알려주세요',
    consent: true,
    token: 'tok',
  })
  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/chat-event'))).toBe(true)
  )
  expect(JSON.parse(sub[1].body).website).toBe('')
})

it('해결됐어요 → 접수 요청 없음', async () => {
  fetchMock.mockImplementation(async (url: string) =>
    String(url).endsWith('/answer')
      ? res(200, { kind: 'answer', text: '답', sig: 's' })
      : res(204, {})
  )
  setup()
  type('메시지 입력', '질문')
  fireEvent.click(await screen.findByRole('button', { name: '해결됐어요' }))
  expect(await screen.findByText('도움이 되어 다행이에요')).toBeInTheDocument()
  expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/submissions'))).toBe(false)
})

it('동의하지 않으면 대체 연락처 표시', async () => {
  const f = { ...form, chat: { ...form.chat, fallbackContact: '메일: help@example.com' } }
  fetchMock.mockImplementation(async (url: string) =>
    String(url).endsWith('/answer') ? res(200, { kind: 'intake' }) : res(204, {})
  )
  render(<PublicInquiryChat form={f} token="tok" embed={false} />)
  type('메시지 입력', '질문')
  await screen.findByText('성함을 알려 주세요')
  type('메시지 입력', '홍길동')
  type('메시지 입력', 'hong@example.com')
  fireEvent.click(await screen.findByRole('button', { name: '이대로 접수하기' }))
  fireEvent.click(screen.getByRole('button', { name: '동의하지 않아요' }))
  expect(await screen.findByText('메일: help@example.com')).toBeInTheDocument()
  expect(screen.getByText('동의하지 않으면 접수할 수 없어요')).toBeInTheDocument()
})

it('requiredInfo → followup 본문 전달, 실패하면 질문 없이 진행·유형 표시', async () => {
  const f = { ...form, requiredInfo: [{ id: 'ri1', publicQuestion: '수량은?' }] }
  fetchMock.mockImplementation(async (url: string) => {
    if (String(url).endsWith('/answer')) return res(200, { kind: 'intake' })
    if (String(url).endsWith('/followup')) throw new Error('boom')
    return res(204, {})
  })
  render(<PublicInquiryChat form={f} token="tok" embed={false} />)
  fireEvent.click(screen.getByRole('button', { name: '협업 문의' }))
  type('메시지 입력', '단가 알려주세요')
  await screen.findByText('성함을 알려 주세요')
  const fu = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/followup'))!
  expect(JSON.parse(fu[1].body)).toMatchObject({
    body: '단가 알려주세요',
    token: 'tok',
    website: '',
  })
  type('메시지 입력', '홍길동')
  type('메시지 입력', 'hong@example.com')
  await screen.findByRole('button', { name: '이대로 접수하기' })
  expect(screen.getByText('유형')).toBeInTheDocument()
  expect(screen.getAllByText('협업 문의').length).toBeGreaterThan(0)
})

it('닫기 버튼은 launcher 패널에서만 보이고 inline embed 에는 없다', () => {
  const { unmount } = render(<PublicInquiryChat form={form} token="tok" embed launcher />)
  expect(screen.getByRole('button', { name: '닫기' })).toBeInTheDocument()
  unmount()
  render(<PublicInquiryChat form={form} token="tok" embed />)
  expect(screen.queryByRole('button', { name: '닫기' })).toBeNull()
})

it('answer 요청에 폼 토큰을 싣는다', async () => {
  fetchMock.mockImplementation(async (url: string) =>
    String(url).endsWith('/answer') ? res(200, { kind: 'intake' }) : res(204, {})
  )
  setup()
  type('메시지 입력', '질문')
  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/answer'))).toBe(true)
  )
  const a = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/answer'))!
  expect(JSON.parse(a[1].body).token).toBe('tok')
})

it('preview 는 첫 화면만 그리고 요청·자동 스크롤이 없다', () => {
  render(<PublicInquiryChat form={form} token="" embed preview />)
  expect(screen.getByText('안녕하세요, 에이엠엘입니다.')).toBeInTheDocument()
  const chip = screen.getByRole('button', { name: '협업 문의' })
  expect(chip).toBeDisabled()
  fireEvent.click(chip)
  expect(screen.getByLabelText('메시지 입력')).toBeDisabled()
  expect(screen.getByRole('button', { name: '보내기' })).toBeDisabled()
  expect(screen.getByText('미리보기에서는 대화가 진행되지 않습니다')).toBeInTheDocument()
  expect(fetchMock).not.toHaveBeenCalled()
  expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()
})
