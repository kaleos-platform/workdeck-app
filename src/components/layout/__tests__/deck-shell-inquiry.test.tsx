import { render } from '@testing-library/react'
import { DeckShell } from '../deck-shell'

jest.mock('next/script', () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => <script {...props} />,
}))
jest.mock('@/lib/domain', () => ({ getAppOrigin: () => 'https://app.test' }))
jest.mock('@/lib/api-helpers', () => ({ resolveSpaceContext: async () => ({ error: {} }) }))
jest.mock('@/lib/spaces/current-space', () => ({ listMemberships: jest.fn() }))
jest.mock('@/components/layout/header', () => ({ Header: () => null }))
jest.mock('@/components/layout/sidebar', () => ({ Sidebar: () => null }))
jest.mock('@/components/layout/mobile-navigation', () => ({ MobileNavigation: () => null }))
jest.mock('@/components/layout/space-fetch-guard', () => ({ SpaceFetchGuard: () => null }))
afterEach(() => {
  delete process.env.NEXT_PUBLIC_APP_INQUIRY_ENABLED
  delete process.env.NEXT_PUBLIC_INQUIRY_FORM_ID
})
it.each([
  ['1', '12345678', true],
  ['', '12345678', false],
  ['1', '', false],
])('switch=%s form=%s: Script의 삽입 조건과 API 계약', async (enabled, formId, expected) => {
  process.env.NEXT_PUBLIC_APP_INQUIRY_ENABLED = enabled as string
  process.env.NEXT_PUBLIC_INQUIRY_FORM_ID = formId as string
  const { container } = render(await DeckShell({ variant: 'workdeck', children: null }))
  const scripts = container.querySelectorAll('#workdeck-app-inquiry')
  expect(scripts).toHaveLength(expected ? 1 : 0)
  if (expected) {
    expect(scripts[0]).toHaveAttribute('src', 'https://app.test/inquiry/embed.js')
    expect(scripts[0]).toHaveAttribute('data-form', formId)
    expect(scripts[0]).toHaveAttribute('data-mode', 'api')
    expect(scripts[0]).toHaveAttribute('data-source', 'app')
    expect(scripts[0]).toHaveAttribute('strategy', 'afterInteractive')
  }
})
