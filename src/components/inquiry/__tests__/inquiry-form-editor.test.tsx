import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { InquiryFormEditor } from '../inquiry-form-editor'

const mockPush = jest.fn()
jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace: jest.fn(), push: mockPush }),
}))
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
  const sw = await screen.findByRole('switch', { name: /대화로 먼저 안내하기/ })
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

describe('[← 폼 관리] 이탈 경고', () => {
  const back = () => screen.getByRole('link', { name: /폼 관리/ })
  const edit = () =>
    fireEvent.change(screen.getByLabelText('폼 이름'), { target: { value: '고친 이름' } })

  it('편집 전에는 확인창 없이, 편집 후에는 확인창이 뜬다', async () => {
    mockApi()
    render(<InquiryFormEditor formId="f1" canAdmin />)
    await screen.findByLabelText('폼 이름')
    fireEvent.click(back())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    edit()
    fireEvent.click(back())
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('저장하지 않은 변경이 있습니다. 버리고 이동할까요?')
  })

  it('저장 성공 뒤에는 확인창이 없다', async () => {
    mockApi()
    render(<InquiryFormEditor formId="f1" canAdmin />)
    await screen.findByLabelText('폼 이름')
    edit()
    fireEvent.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(saved().name).toBe('고친 이름'))
    await waitFor(() =>
      expect((screen.getByRole('button', { name: '저장' }) as HTMLButtonElement).disabled).toBe(
        false
      )
    )
    fireEvent.click(back())
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('저장 실패 뒤에는 확인창이 뜬다', async () => {
    mockApi()
    const base = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
      init?.method === 'PATCH' ? json({ message: '실패' }, 500) : base(url, init)
    )
    render(<InquiryFormEditor formId="f1" canAdmin />)
    await screen.findByLabelText('폼 이름')
    edit()
    fireEvent.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() =>
      expect((screen.getByRole('button', { name: '저장' }) as HTMLButtonElement).disabled).toBe(
        false
      )
    )
    fireEvent.click(back())
    expect(await screen.findByRole('alertdialog')).toBeTruthy()
  })

  it('저장 중에는 [← 폼 관리] 가 비활성이다', async () => {
    mockApi()
    let release!: () => void
    const base = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') await new Promise<void>((r) => (release = r))
      return base(url, init)
    })
    render(<InquiryFormEditor formId="f1" canAdmin />)
    await screen.findByLabelText('폼 이름')
    edit()
    fireEvent.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(back().getAttribute('aria-disabled')).toBe('true'))
    fireEvent.click(back())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    release()
    await waitFor(() => expect(back().getAttribute('aria-disabled')).toBe('false'))
  })
})
