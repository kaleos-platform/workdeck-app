import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
  await screen.findByLabelText('폼 이름')
  fireEvent.mouseDown(screen.getAllByRole('tab', { name: '대화창' })[0]!, { button: 0 })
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

describe('미리보기·삽입 코드', () => {
  const writeText = jest.fn()
  beforeEach(() => {
    writeText.mockReset().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  })

  it('대화 시작이 켜져 있으면 미리보기는 대화창 탭이 기본이고 요청을 보내지 않는다', async () => {
    mockApi()
    render(<InquiryFormEditor formId={null} canAdmin />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2)) // brands·settings 뿐
    const preview = within(screen.getByRole('complementary', { name: '미리보기' }))
    expect(preview.getByRole('tab', { name: '대화창' }).getAttribute('aria-selected')).toBe('true')
    expect(preview.getByText('미리보기에서는 대화가 진행되지 않습니다')).toBeTruthy()
    const input = preview.getByLabelText('메시지 입력') as HTMLInputElement
    expect(input.disabled).toBe(true)
    // 인사말 편집이 바로 반영되고, 칩·입력은 눌러도 요청이 없다
    fireEvent.change(screen.getByLabelText('인사말'), { target: { value: '반갑습니다 미리보기' } })
    expect(preview.getByText('반갑습니다 미리보기')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '칩 추가' }))
    fireEvent.change(screen.getByLabelText('칩 1 문구'), { target: { value: '견적 문의' } })
    const chip = preview.getByRole('button', { name: '견적 문의' }) as HTMLButtonElement
    expect(chip.disabled).toBe(true)
    fireEvent.click(chip)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('대화 시작이 꺼져 있으면 폼 탭이 기본이고 대화창 탭에는 안내만 보인다', async () => {
    mockApi({ broken: true })
    render(<InquiryFormEditor formId="f1" canAdmin />)
    await screen.findByLabelText('폼 이름')
    const preview = within(screen.getByRole('complementary', { name: '미리보기' }))
    expect(preview.getByRole('tab', { name: '폼' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.mouseDown(preview.getByRole('tab', { name: '대화창' }), { button: 0 })
    expect(preview.getAllByText('꺼져 있으면 방문자는 폼을 바로 봅니다.').length).toBeGreaterThan(0)
    expect(screen.queryByLabelText('인사말')).toBeNull()
  })

  it('탭을 바꾸면 왼쪽 입력과 미리보기가 같이 바뀐다', async () => {
    mockApi()
    render(<InquiryFormEditor formId={null} canAdmin />)
    const preview = within(screen.getByRole('complementary', { name: '미리보기' }))
    expect(screen.getByLabelText('인사말')).toBeTruthy()
    expect(screen.queryByLabelText('머리말 (폼 위에 표시)')).toBeNull()
    fireEvent.mouseDown(preview.getByRole('tab', { name: '폼' }), { button: 0 })
    expect(screen.queryByLabelText('인사말')).toBeNull()
    expect(screen.getByLabelText('머리말 (폼 위에 표시)')).toBeTruthy()
    expect(preview.queryByLabelText('메시지 입력')).toBeNull()
    // 왼쪽 탭도 같은 상태
    fireEvent.mouseDown(screen.getAllByRole('tab', { name: '대화창' })[0]!, { button: 0 })
    expect(screen.getByLabelText('인사말')).toBeTruthy()
    expect(preview.getByLabelText('메시지 입력')).toBeTruthy()
  })

  it('읽기 전용에서도 탭은 눌리고 입력은 비활성이다', async () => {
    mockApi()
    render(<InquiryFormEditor formId={null} canAdmin={false} />)
    const tab = screen.getAllByRole('tab', { name: '폼' })[0] as HTMLButtonElement
    expect(tab.disabled).toBe(false)
    expect(screen.getByLabelText('인사말').matches(':disabled')).toBe(true)
    fireEvent.mouseDown(tab, { button: 0 })
    expect(screen.getByLabelText('머리말 (폼 위에 표시)').matches(':disabled')).toBe(true)
  })

  it('추가 질문이 미완성이어도 대화창 미리보기는 사라지지 않는다', async () => {
    mockApi()
    render(<InquiryFormEditor formId={null} canAdmin />)
    fireEvent.change(screen.getByLabelText('완료 문구 (접수 후 안내)'), {
      target: { value: '초안 완료 문구' },
    })
    fireEvent.click(screen.getByRole('button', { name: '질문 추가' }))
    const preview = within(screen.getByRole('complementary', { name: '미리보기' }))
    // 폼 미리보기는 안내 문구, 대화창 미리보기는 그대로 유지
    fireEvent.mouseDown(preview.getByRole('tab', { name: '폼' }), { button: 0 })
    expect(preview.getByText(/질문 문구와 선택지를 모두 입력하면/)).toBeTruthy()
    fireEvent.mouseDown(preview.getByRole('tab', { name: '대화창' }), { button: 0 })
    expect(preview.getByLabelText('메시지 입력')).toBeTruthy()
  })

  it('미완성 질문 저장은 입력 옆 오류를 남기고 저장 요청을 보내지 않으며, 고치면 사라진다', async () => {
    mockApi()
    render(<InquiryFormEditor formId={null} canAdmin />)
    fireEvent.change(screen.getByLabelText('폼 이름'), { target: { value: '새 폼' } })
    fireEvent.click(screen.getByRole('button', { name: '질문 추가' }))
    fireEvent.click(screen.getByRole('button', { name: '저장' }))
    const input = screen.getByLabelText('질문 1 문구')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByRole('alert').textContent).toContain('질문 문구를 입력해 주세요.')
    expect(document.activeElement).toBe(input)
    expect(fetchMock.mock.calls.some(([, i]) => i?.method === 'POST')).toBe(false)
    fireEvent.change(input, { target: { value: '궁금한 점' } })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(input.getAttribute('aria-invalid')).toBe('false')
  })

  it('삽입 코드는 접힌 한 줄에서 복사되고, 고른 방식·출처가 접어도 반영된다', async () => {
    mockApi()
    render(<InquiryFormEditor formId="f1" canAdmin />)
    await screen.findByLabelText('폼 이름')
    fireEvent.click(await screen.findByRole('button', { name: '펼치기' }))
    fireEvent.change(screen.getByLabelText('삽입 방식'), { target: { value: 'inline' } })
    fireEvent.change(screen.getByLabelText(/출처 값/), { target: { value: 'homepage' } })
    fireEvent.click(screen.getByRole('button', { name: '접기' }))
    expect(screen.queryByLabelText('삽입 방식')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '코드 복사' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    const code = writeText.mock.calls[0]![0] as string
    expect(code).toContain('data-form="u1"')
    expect(code).toContain('data-source="homepage"')
    expect(code).not.toContain('data-mode="launcher"')
    fireEvent.click(screen.getByRole('button', { name: '링크 복사' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2))
    expect(writeText.mock.calls[1]![0]).toContain('/f/u1')
  })
})
