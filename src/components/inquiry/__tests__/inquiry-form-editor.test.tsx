import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { InquiryFormEditor } from '../inquiry-form-editor'

jest.mock('next/navigation', () => ({ useRouter: () => ({ replace: jest.fn() }) }))
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))

const json = (body: unknown, status = 200) => ({ status, ok: status < 300, json: async () => body })
const fetchMock = jest.fn()

function mockApi(formFields?: unknown) {
  fetchMock.mockReset()
  global.fetch = fetchMock as unknown as typeof fetch
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === '/api/d/inquiry/brands') return json({ brands: [] })
    if (url === '/api/d/inquiry/settings')
      return json({ categories: [{ key: 'quote', label: '견적', active: true }] })
    if (init?.method === 'POST' || init?.method === 'PATCH') return json({ form: { id: 'f1' } })
    return json({
      form: { uuid: 'u1', name: '폼', brandId: null, isActive: true, fields: formFields },
    })
  })
}
const saved = () => {
  const call = fetchMock.mock.calls.find(([, i]) => i?.method === 'POST' || i?.method === 'PATCH')
  return JSON.parse(call[1].body)
}

it('칩 추가 후 저장 body에 chat.chips 포함', async () => {
  mockApi()
  render(<InquiryFormEditor formId={null} canAdmin />)
  fireEvent.click(screen.getByRole('button', { name: '칩 추가' }))
  fireEvent.change(screen.getByLabelText('칩 1 문구'), { target: { value: '견적 문의' } })
  fireEvent.change(screen.getByLabelText('폼 이름'), { target: { value: '새 폼' } })
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() =>
    expect(saved().fields.chat.chips).toEqual([{ label: '견적 문의', categoryKey: null }])
  )
  expect(saved().fields.chat.enabled).toBe(true)
})

it('칩 6개면 추가 버튼 비활성', async () => {
  mockApi()
  render(<InquiryFormEditor formId={null} canAdmin />)
  const add = screen.getByRole('button', { name: '칩 추가' })
  for (let i = 0; i < 6; i++) fireEvent.click(add)
  expect((add as HTMLButtonElement).disabled).toBe(true)
})

it('필드가 깨진 기존 폼은 대화 시작이 꺼진 채로 열린다', async () => {
  mockApi({ broken: true })
  render(<InquiryFormEditor formId="f1" canAdmin />)
  const sw = await screen.findByRole('switch', { name: '대화 시작 사용' })
  expect(sw.getAttribute('aria-checked')).toBe('false')
})

it('문구가 빈 칩은 저장 body 에서 뺀다', async () => {
  mockApi()
  render(<InquiryFormEditor formId={null} canAdmin />)
  fireEvent.click(screen.getByRole('button', { name: '칩 추가' }))
  fireEvent.click(screen.getByRole('button', { name: '칩 추가' }))
  fireEvent.change(screen.getByLabelText('칩 2 문구'), { target: { value: '견적' } })
  fireEvent.change(screen.getByLabelText('폼 이름'), { target: { value: '새 폼' } })
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() =>
    expect(saved().fields.chat.chips).toEqual([{ label: '견적', categoryKey: null }])
  )
})
