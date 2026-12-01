import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { InquiryBrandSettings } from '../inquiry-settings-brand'

jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))

const json = (body: unknown, status = 200) => ({ status, ok: status < 300, json: async () => body })
const common = {
  brandId: null,
  knowledgeMd: '',
  replyTemplateMd: '',
  signatureMd: '',
  requiredInfo: [],
  mailboxId: 'm1',
}
const fetchMock = jest.fn()

beforeEach(() => {
  fetchMock.mockReset()
  global.fetch = fetchMock as unknown as typeof fetch
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === '/api/d/inquiry/brands') return json({ brands: [] })
    if (url === '/api/d/inquiry/mailboxes')
      return json({ mailboxes: [{ id: 'm1', emailAddress: 'a@x.kr', status: 'ACTIVE' }] })
    if (init?.method === 'PUT') return json({ setting: { ...common, mailboxId: null } })
    return json({ settings: [common] })
  })
})

it('발신 메일함을 "선택 안 함"으로 바꿔 저장하면 mailboxId null 을 보낸다', async () => {
  render(<InquiryBrandSettings />)
  const trigger = await screen.findByRole('combobox', { name: '발신 메일함' })
  expect(trigger.textContent).toContain('a@x.kr')
  fireEvent.click(trigger)
  fireEvent.click(await screen.findByRole('option', { name: '선택 안 함' }))
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => {
    const put = fetchMock.mock.calls.find(([, i]) => i?.method === 'PUT')
    expect(JSON.parse(put[1].body)).toMatchObject({ brandId: null, mailboxId: null })
  })
})

it('공개 FAQ 입력이 PUT body publicFaqMd로', async () => {
  render(<InquiryBrandSettings />)
  const ta = await screen.findByLabelText(/공개 FAQ/)
  fireEvent.change(ta, { target: { value: '배송은 3일 걸려요' } })
  expect(screen.getByText('10/10000')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => {
    const put = fetchMock.mock.calls.find(([, i]) => i?.method === 'PUT')
    expect(JSON.parse(put[1].body)).toMatchObject({ publicFaqMd: '배송은 3일 걸려요' })
  })
})
