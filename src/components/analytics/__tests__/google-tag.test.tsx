import { render } from '@testing-library/react'
import type { GoogleTag } from '../google-tag'

jest.mock('next/navigation', () => ({ usePathname: () => '/signup' }))
jest.mock('next/script', () => ({
  __esModule: true,
  default: ({ src, id }: { src?: string; id?: string }) => (
    <script data-testid="gtag" data-src={src} data-id={id} />
  ),
}))
jest.mock('@/lib/analytics', () => ({ syncPageContext: jest.fn(), track: jest.fn() }))

// GA_ID 는 모듈 로드 시점에 읽는다
process.env.NEXT_PUBLIC_GA_ID = 'G-TEST'
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { GoogleTag: Tag } = require('../google-tag') as { GoogleTag: typeof GoogleTag }
const at = (path: string) => window.history.replaceState({}, '', path)

afterEach(() => at('/'))

it('/signup?lead= 토큰 URL 에서는 gtag 스크립트를 렌더하지 않는다', () => {
  at('/signup?lead=id.1234567890.sig')
  const { container } = render(<Tag />)
  expect(container.querySelector('[data-testid="gtag"]')).toBeNull()
})
it('토큰 없는 /signup 에서는 렌더한다', () => {
  at('/signup?redirectTo=%2Fmy-deck')
  const { container } = render(<Tag />)
  expect(container.querySelectorAll('[data-testid="gtag"]').length).toBeGreaterThan(0)
})
