import { render, screen } from '@testing-library/react'
import { FeedbackDetail, type FeedbackDetailData } from '../feedback-detail'

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }) }))
jest.mock('@/lib/auth/mfa-client', () => ({
  fetchWithMfa: jest.fn().mockResolvedValue({ ok: true, json: async () => [] }),
}))

const base: FeedbackDetailData = {
  id: 'fb-1',
  type: 'BUG',
  status: 'NEW',
  body: '본문',
  pagePath: null,
  userAgent: null,
  submitter: { kind: 'user', label: 'qa@example.com', email: 'qa@example.com' },
  spaceName: '크림드',
  memo: '',
  createdAt: '2026-11-27T05:00:00Z',
  deleteAt: null,
}

it('사용자 접수는 mailto 링크', () => {
  render(<FeedbackDetail feedback={base} />)
  expect(screen.getByRole('link', { name: 'qa@example.com' })).toHaveAttribute(
    'href',
    'mailto:qa@example.com'
  )
})

it('에이전트 접수(userId null)는 배지·이름·Space 를 보여주고 mailto 가 없다', () => {
  const { container } = render(
    <FeedbackDetail
      feedback={{ ...base, submitter: { kind: 'agent', label: '에밀리' }, spaceName: '의식주' }}
    />
  )
  expect(container).toHaveTextContent('에이전트')
  expect(container).toHaveTextContent('에밀리')
  expect(container).toHaveTextContent('의식주')
  expect(container.querySelector('a[href^="mailto:"]')).toBeNull()
})
