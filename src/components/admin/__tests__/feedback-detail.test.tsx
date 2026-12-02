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

const replyProps = {
  recipient: { reason: '답변 불가' },
  replyTo: 'hello@workdeck.work',
  replies: [],
}

it('사용자 접수는 mailto 링크', () => {
  render(<FeedbackDetail feedback={base} {...replyProps} />)
  expect(screen.getByRole('link', { name: 'qa@example.com' })).toHaveAttribute(
    'href',
    'mailto:qa@example.com'
  )
})

it('에이전트 접수(userId null)는 배지·이름·Space 를 보여주고 mailto 가 없다', () => {
  const { container } = render(
    <FeedbackDetail
      feedback={{ ...base, submitter: { kind: 'agent', label: '에밀리' }, spaceName: '의식주' }}
      {...replyProps}
    />
  )
  expect(container).toHaveTextContent('에이전트')
  expect(container).toHaveTextContent('에밀리')
  expect(container).toHaveTextContent('의식주')
  expect(container.querySelector('a[href^="mailto:"]')).toBeNull()
})

it('답변 발송으로 상태가 바뀌어 새 값이 오면 상태 선택란도 따라간다', () => {
  const { rerender } = render(<FeedbackDetail feedback={base} {...replyProps} />)
  expect(screen.getByRole('combobox', { name: '상태' })).toHaveTextContent('접수')
  rerender(<FeedbackDetail feedback={{ ...base, status: 'DONE' }} {...replyProps} />)
  expect(screen.getByRole('combobox', { name: '상태' })).toHaveTextContent('완료')
  expect(screen.getByRole('button', { name: '저장' })).toBeDisabled()
})
