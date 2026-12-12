import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { toast } from 'sonner'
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
afterEach(async () => {
  await act(async () => {})
})

const saved = () => {
  const call = fetchMock.mock.calls.find(([, i]) => i?.method === 'POST' || i?.method === 'PATCH')
  return JSON.parse(call[1].body)
}

it('칩 추가 후 저장 body에 chat.chips 포함', async () => {
  mockApi()
  await act(async () => {
    render(<InquiryFormEditor formId={null} canAdmin />)
  })
  fireEvent.click(screen.getByRole('button', { name: '유형 추가' }))
  fireEvent.change(screen.getByLabelText('유형 1 이름'), { target: { value: '견적 문의' } })
  fireEvent.change(screen.getByLabelText('폼 이름'), { target: { value: '새 폼' } })
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() =>
    expect(saved().fields.chat.chips).toEqual([{ label: '견적 문의', categoryKey: null }])
  )
  expect(saved().fields.chat.enabled).toBe(true)
})

it('칩 6개면 추가 버튼 비활성', async () => {
  mockApi()
  await act(async () => {
    render(<InquiryFormEditor formId={null} canAdmin />)
  })
  const add = screen.getByRole('button', { name: '유형 추가' })
  for (let i = 0; i < 6; i++) fireEvent.click(add)
  expect((add as HTMLButtonElement).disabled).toBe(true)
})

it('필드가 깨진 기존 폼은 대화 시작이 꺼진 채로 열린다', async () => {
  mockApi({ broken: true })
  await act(async () => {
    render(<InquiryFormEditor formId="f1" canAdmin />)
  })
  await screen.findByLabelText('폼 이름')
  expect(screen.getByRole('radio', { name: '폼' })).toBeChecked()
})

it('문구가 빈 칩은 저장 body 에서 뺀다', async () => {
  mockApi()
  await act(async () => {
    render(<InquiryFormEditor formId={null} canAdmin />)
  })
  fireEvent.click(screen.getByRole('button', { name: '유형 추가' }))
  fireEvent.click(screen.getByRole('button', { name: '유형 추가' }))
  fireEvent.change(screen.getByLabelText('유형 2 이름'), { target: { value: '견적' } })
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
    await act(async () => {
      render(<InquiryFormEditor formId="f1" canAdmin />)
    })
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
    await act(async () => {
      render(<InquiryFormEditor formId="f1" canAdmin />)
    })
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
    await act(async () => {
      render(<InquiryFormEditor formId="f1" canAdmin />)
    })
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
    await act(async () => {
      render(<InquiryFormEditor formId="f1" canAdmin />)
    })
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
    await act(async () => {
      render(<InquiryFormEditor formId={null} canAdmin />)
    })
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2)) // brands·settings 뿐
    const preview = within(screen.getByRole('complementary', { name: '미리보기' }))
    expect(preview.getByRole('tab', { name: '대화창' }).getAttribute('aria-selected')).toBe('true')
    expect(preview.getByText('미리보기에서는 대화가 진행되지 않습니다')).toBeTruthy()
    const input = preview.getByLabelText('메시지 입력') as HTMLInputElement
    expect(input.disabled).toBe(true)
    // 인사말 편집이 바로 반영되고, 칩·입력은 눌러도 요청이 없다
    fireEvent.change(screen.getByRole('textbox', { name: '첫 안내 문구' }), {
      target: { value: '반갑습니다 미리보기' },
    })
    expect(preview.getByText('반갑습니다 미리보기')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '유형 추가' }))
    fireEvent.change(screen.getByLabelText('유형 1 이름'), { target: { value: '견적 문의' } })
    const chip = preview.getByRole('button', { name: '견적 문의' }) as HTMLButtonElement
    expect(chip.disabled).toBe(true)
    fireEvent.click(chip)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('방문자 화면이 폼이어도 대화창 미리보기를 볼 수 있다', async () => {
    mockApi({ broken: true })
    await act(async () => {
      render(<InquiryFormEditor formId="f1" canAdmin />)
    })
    await screen.findByLabelText('폼 이름')
    const preview = within(screen.getByRole('complementary', { name: '미리보기' }))
    expect(preview.getByRole('tab', { name: '폼' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.mouseDown(preview.getByRole('tab', { name: '대화창' }), { button: 0 })
    expect(preview.getByText('방문자에게는 폼이 보입니다.')).toBeInTheDocument()
    expect(preview.getByLabelText('메시지 입력')).toBeDisabled()
    expect(screen.getByRole('radio', { name: '폼' })).toBeChecked()
  })

  it('미리보기 탭을 바꿔도 공통 입력과 방문자 화면은 유지된다', async () => {
    mockApi()
    await act(async () => {
      render(<InquiryFormEditor formId={null} canAdmin />)
    })
    const preview = within(screen.getByRole('complementary', { name: '미리보기' }))
    expect(screen.getByRole('textbox', { name: '첫 안내 문구' })).toBeInTheDocument()
    fireEvent.mouseDown(preview.getByRole('tab', { name: '폼' }), { button: 0 })
    expect(screen.getByRole('textbox', { name: '첫 안내 문구' })).toBeInTheDocument()
    expect(preview.queryByLabelText('메시지 입력')).toBeNull()
    expect(screen.getByRole('radio', { name: '대화창' })).toBeChecked()
    fireEvent.mouseDown(preview.getByRole('tab', { name: '대화창' }), { button: 0 })
    expect(preview.getByLabelText('메시지 입력')).toBeInTheDocument()
  })

  it('읽기 전용에서도 미리보기 탭은 눌리고 공통 입력은 비활성이다', async () => {
    mockApi()
    await act(async () => {
      render(<InquiryFormEditor formId={null} canAdmin={false} />)
    })
    const preview = within(screen.getByRole('complementary', { name: '미리보기' }))
    const tab = preview.getByRole('tab', { name: '폼' }) as HTMLButtonElement
    expect(tab.disabled).toBe(false)
    expect(screen.getByRole('textbox', { name: '첫 안내 문구' })).toBeDisabled()
    fireEvent.mouseDown(tab, { button: 0 })
    expect(screen.getByRole('textbox', { name: '첫 안내 문구' })).toBeDisabled()
    expect(screen.getByRole('radio', { name: '폼' })).toBeDisabled()
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
  })

  it('추가 질문이 미완성이어도 대화창 미리보기는 사라지지 않는다', async () => {
    mockApi()
    await act(async () => {
      render(<InquiryFormEditor formId={null} canAdmin />)
    })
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
    await act(async () => {
      render(<InquiryFormEditor formId={null} canAdmin />)
    })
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
    await act(async () => {
      render(<InquiryFormEditor formId="f1" canAdmin />)
    })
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

const baseFields = {
  phone: { enabled: false, required: false },
  company: { enabled: false, required: false },
  questions: [],
}

it('방문자 화면 라디오가 chat.enabled를 저장하고 미리보기도 따른다', async () => {
  mockApi()
  await act(async () => {
    render(<InquiryFormEditor formId={null} canAdmin />)
  })
  fireEvent.click(screen.getByRole('radio', { name: '폼' }))
  fireEvent.change(screen.getByLabelText('폼 이름'), { target: { value: '새 폼' } })
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => expect(saved().fields.chat.enabled).toBe(false))
  expect(
    within(screen.getByRole('complementary', { name: '미리보기' })).getByRole('tab', { name: '폼' })
  ).toHaveAttribute('aria-selected', 'true')
})

it('한쪽만 있는 안내는 열기·다른 항목 저장 때 보존하고 안내를 고칠 때만 양쪽에 저장한다', async () => {
  mockApi({ ...baseFields, intro: '기존 폼 안내', chat: { enabled: false, chips: [] } })
  await act(async () => {
    render(<InquiryFormEditor formId="f1" canAdmin />)
  })
  const intro = await screen.findByRole('textbox', { name: '첫 안내 문구' })
  expect(intro).toHaveValue('기존 폼 안내')
  fireEvent.click(screen.getByRole('link', { name: /폼 관리/ }))
  expect(screen.queryByRole('alertdialog')).toBeNull()
  fireEvent.change(screen.getByLabelText('폼 이름'), { target: { value: '이름 변경' } })
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => expect(saved().fields.intro).toBe('기존 폼 안내'))
  expect(saved().fields.chat.greeting).toBeUndefined()
  await waitFor(() => expect(screen.getByRole('button', { name: '저장' })).not.toBeDisabled())
  fetchMock.mockClear()
  fireEvent.change(intro, { target: { value: '새 공통 안내' } })
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => expect(saved().fields.chat.greeting).toBe('새 공통 안내'))
  expect(saved().fields.intro).toBe('새 공통 안내')
})

it.each(['서로 다른 폼 안내', '가'.repeat(301)])(
  '기존 안내 두 값이 다르거나 길면 개별 편집하고 저장값을 보존한다',
  async (intro) => {
    mockApi({ ...baseFields, intro, chat: { enabled: true, greeting: '대화 안내', chips: [] } })
    await act(async () => {
      render(<InquiryFormEditor formId="f1" canAdmin />)
    })
    expect(await screen.findByLabelText('대화창 인사말')).toHaveValue('대화 안내')
    expect(screen.getByLabelText('폼 머리말')).toHaveValue(intro)
    fireEvent.change(screen.getByLabelText('폼 이름'), { target: { value: '변경' } })
    fireEvent.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(saved().fields.intro).toBe(intro))
    expect(saved().fields.chat.greeting).toBe('대화 안내')
  }
)

describe('로그인 고객 확인', () => {
  const idForm = (enabled: boolean, required = false) => ({
    uuid: 'u1',
    name: '폼',
    brandId: null,
    isActive: true,
    fields: undefined,
    identityEnabled: enabled,
    identityRequired: required,
  })
  function mockIdentity(enabled: boolean, required = false) {
    fetchMock.mockReset()
    global.fetch = fetchMock as unknown as typeof fetch
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/d/inquiry/brands') return json({ brands: [] })
      if (url === '/api/d/inquiry/settings') return json({ categories: [] })
      if (url === '/api/d/inquiry/forms/f1/identity-key' && init?.method === 'POST')
        return json({ secret: 'SECRET-ONCE' })
      if (url === '/api/d/inquiry/forms/f1/identity-key') return json({ success: true })
      return json({ form: idForm(enabled, required) })
    })
  }

  it('키가 없으면 「키 발급」, 발급 후 키를 한 번 보여 주고 관리 버튼이 나온다', async () => {
    mockIdentity(false)
    await act(async () => {
      render(<InquiryFormEditor formId="f1" canAdmin />)
    })
    const issue = await screen.findByRole('button', { name: '키 발급' })
    expect(screen.queryByRole('button', { name: '다시 발급' })).toBeNull()
    fireEvent.click(issue)
    expect(await screen.findByText('SECRET-ONCE')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '다시 발급' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '키 삭제' })).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: '로그인 확인 필수' })).toBeInTheDocument()
  })

  it('일반 폼에서는 필수 활성화를 막고 대화창을 켜고 저장하도록 안내한다', async () => {
    mockIdentity(true)
    await act(async () => {
      render(<InquiryFormEditor formId="f1" canAdmin />)
    })
    expect(await screen.findByRole('switch', { name: '로그인 확인 필수' })).toBeDisabled()
    expect(
      screen.getByText('로그인 확인을 필수로 하려면 대화창을 켜고 먼저 저장해 주세요.')
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: '대화창' }))
    expect(screen.getByRole('switch', { name: '로그인 확인 필수' })).toBeDisabled()
    expect(
      screen.getByText('로그인 확인을 필수로 하려면 대화창을 켜고 먼저 저장해 주세요.')
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: '로그인 확인 필수' })).toBeEnabled()
    )
    expect(
      screen.queryByText('로그인 확인을 필수로 하려면 대화창을 켜고 먼저 저장해 주세요.')
    ).toBeNull()
  })

  it('필수 활성화가 400이면 서버 안내를 보여 주고 필수는 꺼진 채로 둔다', async () => {
    mockIdentity(true)
    await act(async () => {
      render(<InquiryFormEditor formId="f1" canAdmin />)
    })
    await screen.findByRole('switch', { name: '로그인 확인 필수' })
    fireEvent.click(screen.getByRole('radio', { name: '대화창' }))
    fireEvent.click(screen.getByRole('button', { name: '저장' }))
    const toggle = screen.getByRole('switch', { name: '로그인 확인 필수' })
    await waitFor(() => expect(toggle).toBeEnabled())
    const message = '먼저 키를 발급하고 대화창을 켠 뒤 저장해 주세요'
    fetchMock.mockResolvedValueOnce(json({ message }, 400))
    fireEvent.click(toggle)
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message))
    expect(toggle).not.toBeChecked()
  })

  it('대화창을 끈 상태에서도 기존 로그인 필수는 해제할 수 있다', async () => {
    mockIdentity(true, true)
    await act(async () => {
      render(<InquiryFormEditor formId="f1" canAdmin />)
    })
    const toggle = await screen.findByRole('switch', { name: '로그인 확인 필수' })
    expect(toggle).toBeEnabled()
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle).not.toBeChecked())
    expect(toggle).toBeDisabled()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/d/inquiry/forms/f1/identity-key',
      expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ required: false }) })
    )
  })

  it('새로고침(재렌더) 후에는 키 원문이 보이지 않는다', async () => {
    mockIdentity(true)
    await act(async () => {
      render(<InquiryFormEditor formId="f1" canAdmin />)
    })
    await screen.findByRole('button', { name: '다시 발급' })
    expect(screen.queryByText('SECRET-ONCE')).toBeNull()
    expect(screen.getByRole('button', { name: '키 삭제' })).toBeInTheDocument()
  })
})
