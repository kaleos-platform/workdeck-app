import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { UsersTable } from '../users-table'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }))

const user = {
  id: 'u1',
  email: 'a@b.co',
  name: '홍길동',
  createdAt: '2026-01-01T00:00:00Z',
  signupSource: { landing: 'lead', utm_source: 'google' },
  isOperator: false,
  mfaRequired: false,
  totpEnrolled: null,
  spaceMemberships: [
    { spaceId: 's1', spaceName: '첫 공간', role: 'OWNER' },
    { spaceId: 's2', spaceName: '둘째 공간', role: 'MEMBER' },
  ],
}

beforeEach(() => {
  global.fetch = jest.fn().mockResolvedValue({
    json: async () => ({ users: [user], nextOffset: null }),
  }) as jest.Mock
})

const urls = () => (global.fetch as jest.Mock).mock.calls.map((c) => c[0] as string)

it('모바일 행은 상세 링크이며 가입 경로와 모든 소속을 보인다', async () => {
  render(
    <TooltipProvider>
      <UsersTable />
    </TooltipProvider>
  )
  const link = await screen.findByRole('link', { name: /a@b\.co/ })
  expect(link).toHaveAttribute('href', '/admin/users/u1')
  expect(link).toHaveTextContent('도입 문의 · google')
  expect(link).toHaveTextContent('첫 공간 · 소유자')
  expect(link).toHaveTextContent('둘째 공간 · 구성원')
})

it('모바일 정렬 Select 는 헤더 정렬과 같은 요청을 만든다', async () => {
  render(
    <TooltipProvider>
      <UsersTable />
    </TooltipProvider>
  )
  await screen.findByRole('link', { name: /a@b\.co/ })
  fireEvent.click(screen.getByRole('combobox', { name: '정렬 기준' }))
  fireEvent.click(await screen.findByRole('option', { name: '이메일' }))
  await waitFor(() => expect(urls().at(-1)).toContain('sort=email'))
  const mobile = urls().at(-1)
  cleanup()

  // 헤더 클릭(이메일 → 오름차순 시작)과 같은 쿼리
  render(
    <TooltipProvider>
      <UsersTable />
    </TooltipProvider>
  )
  await screen.findByRole('link', { name: /a@b\.co/ })
  fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: '이메일' }))
  await waitFor(() => expect(urls().at(-1)).toContain('sort=email'))
  expect(urls().at(-1)).toBe(mobile)
})
