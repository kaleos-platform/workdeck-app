import { render, screen, waitFor } from '@testing-library/react'
import { InquirySettings } from '../inquiry-settings'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace: jest.fn() }),
  usePathname: () => '/d/inquiry/settings',
  useSearchParams: () => new URLSearchParams('tab=categories'),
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
