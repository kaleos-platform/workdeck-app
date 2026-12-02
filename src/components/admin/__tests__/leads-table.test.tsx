import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { LeadsTable, type Lead } from '../leads-table'
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }) }))
const lead: Lead = {
  id: 'lead-1',
  deck: 'recruiting',
  name: '담당자',
  phone: '01012345678',
  email: 'lead@example.com',
  companyName: '테스트회사',
  position: '대표',
  employeeCount: '5-9',
  status: 'NEW',
  memo: '',
  createdAt: '2026-01-01T00:00:00Z',
  source: { landing: 'lead', utm_source: 'google' },
  applicationCount: 2,
  joinedAt: null,
  invitedAt: null,
  canSend: true,
  hasReleasedLead: true,
  hasLink: true,
}
const table = (row = lead) => (
  <LeadsTable
    leads={[row]}
    runningDecks={['모집 관리']}
    status=""
    statuses={['NEW', 'CONTACTED', 'CONVERTED', 'DROPPED']}
  />
)
it('출처·중복 문의·가입 정보를 표시하고 종료 신청 발송은 막는다', () => {
  const { rerender } = render(table())
  expect(screen.getByText('도입 문의 · google')).toBeInTheDocument()
  expect(screen.getByText('같은 이메일 신청 2회')).toBeInTheDocument()
  rerender(table({ ...lead, status: 'DROPPED', applicationCount: 1 }))
  expect(screen.getByRole('button', { name: '가입 링크 재발송' })).toBeDisabled()
  expect(screen.queryByText('같은 이메일 신청 1회')).not.toBeInTheDocument()
})
it('준비중 업무 신청 행은 버튼 대신 안내 문구를 보인다', () => {
  const { rerender } = render(
    table({ ...lead, hasReleasedLead: false, hasLink: false, canSend: false })
  )
  expect(screen.getByText('준비중 업무 · 가입 링크 없음')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '가입 링크 재발송' })).not.toBeInTheDocument()
  rerender(
    table({ ...lead, hasReleasedLead: false, hasLink: false, canSend: false, status: 'DROPPED' })
  )
  expect(screen.getByRole('button', { name: '가입 링크 재발송' })).toBeDisabled()
})
it('가입한 주소는 공개 리드가 있어도 버튼 대신 「이미 가입」, 미가입 준비중 신청은 버튼+운영 중 업무 안내 미리보기', () => {
  const joined = { ...lead, joinedAt: '2026-02-01T00:00:00Z' }
  const { rerender } = render(table(joined))
  expect(screen.getByText('가입함')).toBeInTheDocument()
  expect(screen.getByText('이미 가입 · 가입 링크 없음')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '가입 링크 재발송' })).not.toBeInTheDocument()
  rerender(table({ ...lead, hasReleasedLead: false }))
  fireEvent.click(screen.getByRole('button', { name: '가입 링크 재발송' }))
  expect(screen.getByTitle('재발송 메일 미리보기').getAttribute('srcdoc')).toContain(
    '운영 중인 업무(모집 관리)'
  )
})
it('메일 발송 뒤 refresh가 바꾼 상태를 즉시 표시한다', () => {
  const { rerender } = render(table())
  expect(screen.getAllByRole('combobox')[1]).toHaveTextContent('신규')
  rerender(table({ ...lead, status: 'CONTACTED' }))
  expect(screen.getAllByRole('combobox')[1]).toHaveTextContent('연락함')
})
it('발송 다이얼로그는 실제 본문 미리보기에서 메시지를 이스케이프한다', () => {
  render(table())
  fireEvent.click(screen.getByRole('button', { name: '가입 링크 재발송' }))
  const dialog = screen.getByRole('dialog')
  fireEvent.change(within(dialog).getByLabelText('운영자 메시지 (선택)'), {
    target: { value: '<b>안내</b> https://evil.example' },
  })
  const preview = within(dialog).getByTitle('재발송 메일 미리보기')
  expect(preview.getAttribute('srcdoc')).toContain('&lt;b&gt;안내&lt;/b&gt; https://evil.example')
  expect(preview.getAttribute('srcdoc')).not.toContain('href="https://evil.example')
  expect(preview).toHaveAttribute('sandbox', '')
})

it('이미 발송한 응답은 새 발송으로 안내하지 않는다', async () => {
  const { toast } = await import('sonner')
  const success = jest.spyOn(toast, 'success')
  const previousFetch = global.fetch
  global.fetch = jest
    .fn()
    .mockResolvedValue({ ok: true, json: async () => ({ ok: true, alreadySent: true }) })
  try {
    render(table())
    fireEvent.click(screen.getByRole('button', { name: '가입 링크 재발송' }))
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: '가입 링크 재발송' })
    )
    const { waitFor } = await import('@testing-library/react')
    await waitFor(() => expect(success).toHaveBeenCalledWith('오늘 이미 가입 링크를 보냈습니다'))
  } finally {
    global.fetch = previousFetch
    success.mockRestore()
  }
})

describe('모바일 행 Sheet', () => {
  const openSheet = () => {
    fireEvent.click(screen.getByRole('button', { name: /테스트회사/ }))
    return within(screen.getByRole('dialog'))
  }
  const patches = (fetchMock: jest.Mock) =>
    fetchMock.mock.calls.map((c) => [c[0], c[1].method, JSON.parse(c[1].body)])

  it('Sheet 에서 메모를 저장하면 표 행과 같은 PATCH 를 보낸다', async () => {
    const previousFetch = global.fetch
    const fetchMock = jest.fn().mockResolvedValue({ ok: true })
    global.fetch = fetchMock
    try {
      render(table())
      const sheet = openSheet()
      expect(sheet.getByText('같은 이메일 신청 2회')).toBeInTheDocument()
      fireEvent.change(sheet.getByLabelText('테스트회사 메모'), { target: { value: '통화 완료' } })
      fireEvent.click(sheet.getByRole('button', { name: '메모 저장' }))
      await waitFor(() => expect(fetchMock).toHaveBeenCalled())
      expect(patches(fetchMock)).toEqual([
        ['/api/admin/leads/lead-1', 'PATCH', { memo: '통화 완료' }],
      ])
    } finally {
      global.fetch = previousFetch
    }
  })

  it('Sheet 에서 상태를 바꾸면 표 행과 같은 PATCH 를 보낸다', async () => {
    const previousFetch = global.fetch
    const fetchMock = jest.fn().mockResolvedValue({ ok: true })
    global.fetch = fetchMock
    try {
      render(table())
      const sheet = openSheet()
      fireEvent.click(sheet.getByRole('combobox', { name: '테스트회사 상태' }))
      fireEvent.click(await screen.findByRole('option', { name: '연락함' }))
      await waitFor(() => expect(fetchMock).toHaveBeenCalled())
      expect(patches(fetchMock)).toEqual([
        ['/api/admin/leads/lead-1', 'PATCH', { status: 'CONTACTED' }],
      ])
    } finally {
      global.fetch = previousFetch
    }
  })
})
