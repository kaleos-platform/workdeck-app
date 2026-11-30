import { fireEvent, render, screen, waitFor } from '@testing-library/react'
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

function renderForm() {
  return render(
    <PublicInquiryForm
      formUuid="f1"
      fields={fields}
      retentionMonths={12}
      token="tok"
      embed={false}
      preview={false}
    />
  )
}

async function fillAndNext() {
  fireEvent.change(screen.getByLabelText('이름 *'), { target: { value: '홍길동' } })
  fireEvent.change(screen.getByLabelText('이메일 *'), { target: { value: 'a@b.com' } })
  fireEvent.change(screen.getByLabelText('문의 내용 *'), {
    target: { value: '견적을 문의드립니다. 수량은 많습니다.' },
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
