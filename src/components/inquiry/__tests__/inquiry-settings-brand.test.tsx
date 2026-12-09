import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { InquiryBrandSettings } from '../inquiry-settings-brand'

jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))

const json = (body: unknown, status = 200) => ({ status, ok: status < 300, json: async () => body })
const common = {
  brandId: null,
  knowledgeMd: '',
  replyTemplateMd: '',
  signatureMd: '',
  mailFooterNote: '',
  mailFooterShow: null,
  requiredInfo: [],
  mailboxId: 'm1',
}
const identity = {
  name: '미닝랩',
  logoUrl: null,
  accentColor: null,
  contactEmail: 'cs@meaninglab.kr',
  contactPhone: null,
  homepageUrl: null,
  address: null,
  businessNumber: null,
  links: [],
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
    if (url === '/api/d/inquiry/brand-settings/import-signature')
      return json({ text: '미닝랩 드림\n02-111-2222' })
    return json({ settings: [common], mailPreview: { identities: { common: identity } } })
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

it('공개 FAQ·응대 지식 입력칸 대신 응대 지식 화면 링크를 보인다', async () => {
  render(<InquiryBrandSettings />)
  const link = await screen.findByRole('link', { name: '응대 지식 열기' })
  expect(link).toHaveAttribute('href', '/d/inquiry/knowledge')
  expect(screen.queryByLabelText(/공개 FAQ/)).toBeNull()
  expect(screen.queryByLabelText('응대 지식')).toBeNull()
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
    const ta = await screen.findByLabelText('답장 템플릿')
    fireEvent.change(ta, { target: { value: '고친 지식' } })
    await switchTo('미닝랩')
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('저장하지 않은 변경이 있습니다. 버리고 이동할까요?')
    fireEvent.click(screen.getByRole('button', { name: '취소' }))
    expect(screen.getByRole('combobox', { name: '브랜드' }).textContent).toContain('공통')
    expect((screen.getByLabelText('답장 템플릿') as HTMLTextAreaElement).value).toBe('고친 지식')
  })

  it('편집하지 않았으면 확인창 없이 전환한다', async () => {
    withBrand()
    render(<InquiryBrandSettings />)
    await screen.findByLabelText('답장 템플릿')
    await switchTo('미닝랩')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: '브랜드' }).textContent).toContain('미닝랩')
    )
  })
})

describe('답장 메일 구역', () => {
  it('서명·하단 문구를 입력하면 미리보기 iframe 에 반영된다', async () => {
    render(<InquiryBrandSettings />)
    fireEvent.change(await screen.findByLabelText('서명'), { target: { value: '미닝랩 드림' } })
    fireEvent.change(screen.getByLabelText('하단 안내 문구'), {
      target: { value: '평일 10-18시 운영' },
    })
    const frame = screen.getByTitle('답장 메일 미리보기') as HTMLIFrameElement
    expect(frame.getAttribute('sandbox')).toBe('')
    expect(frame.getAttribute('srcdoc')).toContain('미닝랩 드림')
    expect(frame.getAttribute('srcdoc')).toContain('평일 10-18시 운영')
  })

  it('Gmail 서명 불러오기는 서명 칸만 채우고 저장하지 않는다', async () => {
    render(<InquiryBrandSettings />)
    fireEvent.click(await screen.findByRole('button', { name: 'Gmail 서명 불러오기' }))
    await waitFor(() =>
      expect((screen.getByLabelText('서명') as HTMLTextAreaElement).value).toBe(
        '미닝랩 드림\n02-111-2222'
      )
    )
    expect(fetchMock.mock.calls.some(([, i]) => i?.method === 'PUT')).toBe(false)
  })
})
