import { render, screen } from '@testing-library/react'
import { InquiryMailboxSummary } from '../inquiry-mailbox-summary'

const mock = (res: { ok: boolean; body?: unknown }) => {
  global.fetch = jest
    .fn()
    .mockResolvedValue({ ok: res.ok, json: async () => res.body }) as unknown as typeof fetch
}

it('연결된 메일함 목록과 연동 화면 링크를 보여 준다', async () => {
  mock({
    ok: true,
    body: {
      mailboxes: [
        { id: 'm1', emailAddress: 'a@x.kr', sendAsAddress: 'cs@x.kr', status: 'ACTIVE' },
        { id: 'm2', emailAddress: 'b@x.kr', status: 'REAUTH_REQUIRED' },
      ],
    },
  })
  render(<InquiryMailboxSummary />)
  expect(await screen.findByText('cs@x.kr (a@x.kr 계정)')).toBeInTheDocument()
  expect(screen.getByText('다시 연결 필요')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Gmail 연결 관리' })).toHaveAttribute(
    'href',
    '/settings/integrations?open=gmail'
  )
})

it('연결이 없으면 안내 문구와 같은 링크를 보여 준다', async () => {
  mock({ ok: true, body: { mailboxes: [] } })
  render(<InquiryMailboxSummary />)
  expect(await screen.findByText(/Gmail을 연결하면 답장을 내 주소로/)).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Gmail 연결 관리' })).toBeInTheDocument()
})
