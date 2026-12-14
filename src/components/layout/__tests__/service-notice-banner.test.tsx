import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ServiceNoticeBanner, type ServiceNoticeView } from '../service-notice-banner'

const base: ServiceNoticeView = {
  id: 'n1',
  level: 'INFO',
  message: '오늘 밤 점검',
  linkUrl: null,
  updatedAt: '2026-12-14T00:00:00.000Z',
}

beforeEach(() => {
  localStorage.clear()
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ notice: null }) })
})

it.each([
  ['INFO', '안내:', true],
  ['WARNING', '주의:', true],
  ['OUTAGE', '장애:', false],
] as const)('%s: 접두 %s, 닫기 버튼 %s', (level, prefix, closable) => {
  render(<ServiceNoticeBanner initial={{ ...base, level }} poll={false} />)
  const bar = screen.getByRole('status')
  expect(bar).toHaveTextContent(`${prefix} 오늘 밤 점검`)
  expect(!!screen.queryByRole('button', { name: '공지 닫기' })).toBe(closable)
})

it('링크는 https 새 탭 「자세히 보기」', () => {
  render(<ServiceNoticeBanner initial={{ ...base, linkUrl: 'https://a.com/x' }} poll={false} />)
  const a = screen.getByRole('link', { name: '자세히 보기' })
  expect(a).toHaveAttribute('href', 'https://a.com/x')
  expect(a).toHaveAttribute('target', '_blank')
  expect(a).toHaveAttribute('rel', expect.stringContaining('noopener'))
})

it('닫으면 id+updatedAt 키로 저장하고 숨긴다', async () => {
  render(<ServiceNoticeBanner initial={base} />)
  await userEvent.click(screen.getByRole('button', { name: '공지 닫기' }))
  expect(screen.queryByRole('status')).toBeNull()
  expect(localStorage.getItem(`notice-dismissed:n1:${base.updatedAt}`)).toBe('1')
})

it('닫은 공지는 다시 열어도 숨김, updatedAt 이 바뀌면 다시 보임', async () => {
  localStorage.setItem(`notice-dismissed:n1:${base.updatedAt}`, '1')
  const { rerender } = render(<ServiceNoticeBanner initial={base} />)
  await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  rerender(<ServiceNoticeBanner initial={{ ...base, updatedAt: '2026-12-14T01:00:00.000Z' }} />)
  expect(screen.getByRole('status')).toBeInTheDocument()
})

it('장애는 닫기 기록이 있어도 항상 보임', () => {
  localStorage.setItem(`notice-dismissed:n1:${base.updatedAt}`, '1')
  render(<ServiceNoticeBanner initial={{ ...base, level: 'OUTAGE' }} poll={false} />)
  expect(screen.getByRole('status')).toBeInTheDocument()
})

it('폴링: 60초 뒤 재조회 결과로 교체', async () => {
  jest.useFakeTimers()
  const next = { ...base, id: 'n2', message: '새 공지' }
  jest
    .mocked(global.fetch)
    .mockResolvedValue({ ok: true, json: async () => ({ notice: next }) } as never)
  render(<ServiceNoticeBanner initial={null} />)
  expect(screen.queryByRole('status')).toBeNull()
  await act(async () => {
    jest.advanceTimersByTime(60_000)
  })
  expect(global.fetch).toHaveBeenCalledWith(
    '/api/service-notice',
    expect.objectContaining({ cache: 'no-store' })
  )
  expect(screen.getByRole('status')).toHaveTextContent('새 공지')
  jest.useRealTimers()
})

it('조회 실패는 기존 표시 유지', async () => {
  jest.useFakeTimers()
  jest.mocked(global.fetch).mockRejectedValue(new Error('net'))
  render(<ServiceNoticeBanner initial={base} />)
  await act(async () => {
    jest.advanceTimersByTime(60_000)
  })
  expect(screen.getByRole('status')).toBeInTheDocument()
  jest.useRealTimers()
})
