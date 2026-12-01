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
})
