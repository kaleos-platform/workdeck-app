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

describe('브랜드 전환 시 저장 안 한 편집 경고', () => {
  const withBrand = () =>
    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/d/inquiry/brands') return json({ brands: [{ id: 'b1', name: '미닝랩' }] })
      if (url === '/api/d/inquiry/mailboxes') return json({ mailboxes: [] })
      return json({ settings: [common] })
    })
  const switchTo = async (name: string) => {
    fireEvent.click(screen.getByRole('combobox', { name: '브랜드' }))
    fireEvent.click(await screen.findByRole('option', { name }))
  }

  it('편집 후 전환하면 확인창, 취소하면 이전 브랜드와 입력이 유지된다', async () => {
    withBrand()
    render(<InquiryBrandSettings />)
    const ta = await screen.findByLabelText('응대 지식')
    fireEvent.change(ta, { target: { value: '고친 지식' } })
    await switchTo('미닝랩')
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('저장하지 않은 변경이 있습니다. 버리고 이동할까요?')
    fireEvent.click(screen.getByRole('button', { name: '취소' }))
    expect(screen.getByRole('combobox', { name: '브랜드' }).textContent).toContain('공통')
    expect((screen.getByLabelText('응대 지식') as HTMLTextAreaElement).value).toBe('고친 지식')
  })

  it('편집하지 않았으면 확인창 없이 전환한다', async () => {
    withBrand()
    render(<InquiryBrandSettings />)
    await screen.findByLabelText('응대 지식')
    await switchTo('미닝랩')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: '브랜드' }).textContent).toContain('미닝랩')
    )
  })
})
