import type { ComponentProps } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PublicInquiryForm } from '../public-inquiry-form'

const res = (status: number, body: unknown) => ({
  status,
  ok: status < 300,
  json: async () => body,
})
const fetchMock = jest.fn()

const fields = {
  phone: { enabled: false, required: false },
  company: { enabled: false, required: false },
  questions: [],
} as never

function renderForm(props: Partial<ComponentProps<typeof PublicInquiryForm>> = {}) {
  return render(
    <PublicInquiryForm
      formUuid="f1"
      fields={fields}
      retentionMonths={12}
      token="tok"
      embed={false}
      preview={false}
      {...props}
    />
  )
}

async function fillAndNext(body = '견적을 문의드립니다. 수량은 많습니다.') {
  fireEvent.change(screen.getByLabelText('이름 *'), { target: { value: '홍길동' } })
  fireEvent.change(screen.getByLabelText('이메일 *'), { target: { value: 'a@b.com' } })
  fireEvent.change(screen.getByLabelText('문의 내용 *'), {
    target: { value: body },
  })
  fireEvent.click(screen.getByLabelText(/개인정보 수집·이용에 동의/))
  fireEvent.click(screen.getByRole('button', { name: '다음' }))
}

beforeEach(() => {
  fetchMock.mockReset()
  global.fetch = fetchMock as unknown as typeof fetch
})

it('질문이 있으면 보충 질문 단계를 보여 주고, 답이 제출 body 에 들어간다', async () => {
  fetchMock
    .mockResolvedValueOnce(
      res(200, { questions: [{ id: 'ri_1', question: '수량은 몇 개인가요?' }] })
    )
    .mockResolvedValueOnce(res(200, { ok: true }))
  renderForm()
  await fillAndNext()

  const input = await screen.findByLabelText('수량은 몇 개인가요?')
  fireEvent.change(input, { target: { value: '500개' } })
  fireEvent.click(screen.getByRole('button', { name: '보내기' }))

  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
  expect(fetchMock.mock.calls[0][0]).toBe('/api/inquiry-public/forms/f1/followup')
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ token: 'tok', website: '' })
  expect(fetchMock.mock.calls[1][0]).toBe('/api/inquiry-public/forms/f1/submissions')
  expect(JSON.parse(fetchMock.mock.calls[1][1].body).followup).toEqual([
    { id: 'ri_1', answer: '500개' },
  ])
})

it('질문이 없으면 단계 화면 없이 바로 제출한다', async () => {
  fetchMock
    .mockResolvedValueOnce(res(200, { questions: [] }))
    .mockResolvedValueOnce(res(200, { ok: true }))
  renderForm()
  await fillAndNext()
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
  expect(JSON.parse(fetchMock.mock.calls[1][1].body).followup).toBeUndefined()
  expect(await screen.findByRole('status')).toBeTruthy()
})

it('로딩 중 [건너뛰고 보내기]를 누르면 질문 없이 제출한다', async () => {
  fetchMock.mockImplementationOnce(
    (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(new Error('aborted')))
      })
  )
  fetchMock.mockResolvedValueOnce(res(200, { ok: true }))
  renderForm()
  await fillAndNext()
  fireEvent.click(await screen.findByRole('button', { name: '건너뛰고 보내기' }))
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
  expect(fetchMock.mock.calls[1][0]).toBe('/api/inquiry-public/forms/f1/submissions')
})

const chips = [{ label: '서비스 문의', categoryKey: 'support' }]
const callsTo = (path: string) => fetchMock.mock.calls.filter(([url]) => url.endsWith(path))
function mockFaqApi(answer: unknown, status = 200) {
  fetchMock.mockImplementation(async (url: string) => {
    if (url.endsWith('/answer')) return res(status, answer)
    if (url.endsWith('/followup')) return res(200, { questions: [] })
    return res(200, { ok: true })
  })
}

it('문의 유형을 고르지 않으면 첫 유형을 질문이나 제출에 넣지 않는다', async () => {
  mockFaqApi({ kind: 'intake', reason: 'unknown' })
  renderForm({ chips, hasPublicFaq: true })
  await fillAndNext('사용 방법을 알려 주세요')
  await screen.findByText('문의가 접수되었습니다. 확인 후 입력하신 이메일로 답변드리겠습니다.')
  expect(JSON.parse(callsTo('/answer')[0][1].body).question).toBe('사용 방법을 알려 주세요')
  expect(JSON.parse(callsTo('/submissions')[0][1].body).categoryKey).toBeUndefined()
})

it('선택한 문의 유형과 서명된 FAQ 답변을 접수에 전달하고 연락처 입력은 FAQ에서 제외한다', async () => {
  mockFaqApi({ kind: 'answer', text: '설정에서 사용 방법을 확인하세요.', sig: 'signed-turn' })
  renderForm({ chips, hasPublicFaq: true })
  fireEvent.keyDown(screen.getByRole('combobox', { name: '문의 유형' }), { key: 'ArrowDown' })
  fireEvent.click(await screen.findByRole('option', { name: '서비스 문의' }))
  await fillAndNext('어떻게 사용하나요')
  expect(await screen.findByText('설정에서 사용 방법을 확인하세요.')).toBeInTheDocument()
  const answerInput = JSON.parse(callsTo('/answer')[0][1].body)
  expect(answerInput).toEqual({
    chatId: expect.any(String),
    token: 'tok',
    question: '서비스 문의 어떻게 사용하나요',
  })
  expect(callsTo('/submissions')).toHaveLength(0)
  fireEvent.click(screen.getByRole('button', { name: '그래도 문의 남기기' }))
  await waitFor(() => expect(callsTo('/submissions')).toHaveLength(1))
  expect(JSON.parse(callsTo('/submissions')[0][1].body)).toMatchObject({
    categoryKey: 'support',
    chat: {
      chatId: answerInput.chatId,
      faqTurns: [
        { q: answerInput.question, a: '설정에서 사용 방법을 확인하세요.', sig: 'signed-turn' },
      ],
    },
  })
  expect(callsTo('/chat-event').map(([, init]) => JSON.parse(init.body).type)).toEqual([
    'intake_started',
  ])
})

it('FAQ로 해결하면 접수·보충 질문 없이 해결 이벤트만 보낸다', async () => {
  mockFaqApi({ kind: 'answer', text: '설정에서 확인하세요.', sig: 'signed' })
  renderForm({ hasPublicFaq: true })
  await fillAndNext()
  fireEvent.click(await screen.findByRole('button', { name: '해결됐어요' }))
  expect(await screen.findByText('도움이 되었다니 다행입니다.')).toBeInTheDocument()
  expect(callsTo('/submissions')).toHaveLength(0)
  expect(callsTo('/followup')).toHaveLength(0)
  expect(JSON.parse(callsTo('/chat-event')[0][1].body).type).toBe('resolved')
})

it.each([429, 500])('FAQ HTTP %s 이면 기존 접수로 진행한다', async (status) => {
  mockFaqApi({}, status)
  renderForm({ hasPublicFaq: true })
  await fillAndNext()
  await waitFor(() => expect(callsTo('/submissions')).toHaveLength(1))
  expect(JSON.parse(callsTo('/submissions')[0][1].body).chat.intakeReason).toBe('unavailable')
})

it.each([1000, 1001])('FAQ 질의 %s자 경계에서 자르지 않고 호출 여부를 정한다', async (length) => {
  mockFaqApi({ kind: 'intake', reason: 'unknown' })
  renderForm({ hasPublicFaq: true })
  await fillAndNext('가'.repeat(length))
  await waitFor(() => expect(callsTo('/submissions')).toHaveLength(1))
  expect(callsTo('/answer')).toHaveLength(length === 1000 ? 1 : 0)
  if (length === 1000) expect(JSON.parse(callsTo('/answer')[0][1].body).question).toHaveLength(1000)
})

it('공개 FAQ가 없으면 FAQ 호출 없이 기존 접수로 진행한다', async () => {
  mockFaqApi({})
  renderForm({ hasPublicFaq: false })
  await fillAndNext()
  await waitFor(() => expect(callsTo('/submissions')).toHaveLength(1))
  expect(callsTo('/answer')).toHaveLength(0)
})

it('FAQ 실패 후 같은 내용으로 재시도해도 FAQ를 다시 호출하지 않는다', async () => {
  mockFaqApi({ kind: 'intake', reason: 'unknown' })
  const base = fetchMock.getMockImplementation()!
  let submissions = 0
  fetchMock.mockImplementation(async (url: string) => {
    if (url.endsWith('/submissions') && submissions++ === 0) return res(500, {})
    return base(url)
  })
  renderForm({ hasPublicFaq: true })
  await fillAndNext()
  await screen.findByText('문의를 보내지 못했습니다. 잠시 후 다시 시도해 주세요.')
  fireEvent.click(screen.getByRole('button', { name: '다음' }))
  await waitFor(() => expect(callsTo('/submissions')).toHaveLength(2))
  expect(callsTo('/answer')).toHaveLength(1)
})

it('삽입 폼에도 브랜드 머리글·폼 이름·대체 연락처가 보인다', () => {
  renderForm({
    embed: true,
    brand: { name: '브랜드', logoUrl: '/logo.png' },
    formName: '상담 폼',
    fallbackContact: '전화로도 문의하세요',
  })
  expect(screen.getByRole('heading', { name: '브랜드' })).toBeInTheDocument()
  expect(screen.getByText('상담 폼')).toBeInTheDocument()
  expect(screen.getByText('전화로도 문의하세요')).toBeInTheDocument()
})

it('FAQ 로딩 동안 다음 버튼이 사라지고 건너뛰면 접수가 계속된다', async () => {
  mockFaqApi({})
  const base = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation((url: string, init: RequestInit) => {
    if (url.endsWith('/answer'))
      return new Promise((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(new Error('aborted')))
      })
    return base(url, init)
  })
  renderForm({ hasPublicFaq: true })
  await fillAndNext()
  const skip = await screen.findByRole('button', { name: '건너뛰고 계속하기' })
  expect(screen.queryByRole('button', { name: '다음' })).toBeNull()
  fireEvent.click(skip)
  await waitFor(() => expect(callsTo('/submissions')).toHaveLength(1))
  expect(callsTo('/answer')).toHaveLength(1)
})

it('유형 라벨까지 포함해 1000자를 넘으면 FAQ를 건너뛴다', async () => {
  mockFaqApi({})
  renderForm({ chips, hasPublicFaq: true })
  fireEvent.keyDown(screen.getByRole('combobox', { name: '문의 유형' }), { key: 'ArrowDown' })
  fireEvent.click(await screen.findByRole('option', { name: '서비스 문의' }))
  await fillAndNext('가'.repeat(1000))
  await waitFor(() => expect(callsTo('/submissions')).toHaveLength(1))
  expect(callsTo('/answer')).toHaveLength(0)
})

it('FAQ 네트워크 오류 뒤에도 접수할 수 있다', async () => {
  mockFaqApi({})
  const base = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation((url: string, init: RequestInit) =>
    url.endsWith('/answer') ? Promise.reject(new Error('offline')) : base(url, init)
  )
  renderForm({ hasPublicFaq: true })
  await fillAndNext()
  await waitFor(() => expect(callsTo('/submissions')).toHaveLength(1))
  expect(JSON.parse(callsTo('/submissions')[0][1].body).chat.intakeReason).toBe('unavailable')
})

it('FAQ 자동 timeout이면 기존 접수를 계속한다', async () => {
  jest.useFakeTimers()
  try {
    mockFaqApi({})
    const base = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation((url: string, init: RequestInit) => {
      if (url.endsWith('/answer'))
        return new Promise((_resolve, reject) => {
          init.signal!.addEventListener('abort', () => reject(new Error('aborted')))
        })
      return base(url, init)
    })
    renderForm({ hasPublicFaq: true })
    await act(async () => {
      await fillAndNext()
    })
    expect(callsTo('/answer')).toHaveLength(1)
    await act(async () => {
      jest.advanceTimersByTime(10000)
    })
    expect(callsTo('/submissions')).toHaveLength(1)
  } finally {
    jest.useRealTimers()
  }
})

it('FAQ 답변 후 접수가 실패해도 같은 질의의 답변은 재사용한다', async () => {
  mockFaqApi({ kind: 'answer', text: '설정에서 확인하세요.', sig: 'signed' })
  const base = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation((url: string, init: RequestInit) =>
    url.endsWith('/submissions') ? Promise.resolve(res(500, {})) : base(url, init)
  )
  renderForm({ hasPublicFaq: true })
  await fillAndNext()
  fireEvent.click(await screen.findByRole('button', { name: '그래도 문의 남기기' }))
  await screen.findByText('문의를 보내지 못했습니다. 잠시 후 다시 시도해 주세요.')
  fireEvent.click(screen.getByRole('button', { name: '다음' }))
  expect(await screen.findByText('설정에서 확인하세요.')).toBeInTheDocument()
  expect(callsTo('/answer')).toHaveLength(1)
})
