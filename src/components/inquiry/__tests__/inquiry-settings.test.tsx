import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { InquirySettings } from '../inquiry-settings'

let mockTab = 'categories'
jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace: jest.fn() }),
  usePathname: () => '/d/inquiry/settings',
  useSearchParams: () => new URLSearchParams(`tab=${mockTab}`),
}))
jest.mock('sonner', () => ({ toast: { success: jest.fn() } }))

it("'기타' 분류의 사용 Switch 는 비활성이고 나머지는 켜고 끌 수 있다", async () => {
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      categories: [
        { key: 'quote', label: '견적', active: true },
        { key: 'other', label: '기타', active: true },
      ],
      aiEnabled: true,
      rawRetentionMonths: 12,
      slackInstalled: true,
      inquiryChannel: null,
      approvalsChannel: null,
    }),
  }) as unknown as typeof fetch
  render(<InquirySettings />)
  const other = await screen.findByRole('switch', { name: '기타 사용' })
  await waitFor(() => expect((other as HTMLButtonElement).disabled).toBe(true))
  expect((screen.getByRole('switch', { name: '견적 사용' }) as HTMLButtonElement).disabled).toBe(
    false
  )
})

describe('보관 기간 단축 확인', () => {
  const setup = (months: number) => {
    mockTab = 'general'
    const fetchMock = jest.fn().mockImplementation(async (_u: string, init?: RequestInit) => ({
      ok: true,
      json: async () => ({
        categories: [],
        aiEnabled: true,
        rawRetentionMonths: init?.method === 'PUT' ? 3 : months,
        slackInstalled: false,
        inquiryChannel: null,
        approvalsChannel: null,
      }),
    }))
    global.fetch = fetchMock as unknown as typeof fetch
    render(<InquirySettings />)
    return fetchMock
  }
  const pick = async (name: string) => {
    fireEvent.click(await screen.findByRole('combobox', { name: '문의 원문 보관 기간' }))
    fireEvent.click(await screen.findByRole('option', { name }))
  }
  const puts = (f: jest.Mock) => f.mock.calls.filter(([, i]) => i?.method === 'PUT')

  afterEach(() => {
    mockTab = 'categories'
  })

  it('12→3 저장은 확인창을 거친 뒤에만 PUT 한다', async () => {
    const f = setup(12)
    await pick('3개월')
    fireEvent.click(screen.getAllByRole('button', { name: '저장' })[0]!)
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('보관 기간을 3개월로 줄이면')
    expect(puts(f)).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: '줄여서 저장' }))
    await waitFor(() => expect(puts(f)).toHaveLength(1))
  })

  it('3→12 는 확인창 없이 바로 저장한다', async () => {
    const f = setup(3)
    await pick('12개월')
    fireEvent.click(screen.getAllByRole('button', { name: '저장' })[0]!)
    await waitFor(() => expect(puts(f)).toHaveLength(1))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })
})
