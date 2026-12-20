import { render, screen, within } from '@testing-library/react'
import { ErrorsStatus, ErrorsPageTabs } from '../errors-status'
import type { ErrorStatus } from '@/lib/sentry/status-data'

const issue = {
  id: '1',
  shortId: 'APP-1',
  title: '결제 오류',
  culprit: '',
  permalink: 'https://sentry.invalid/1',
  count: 1,
  userCount: 0,
  firstSeen: '2026-12-01T00:00:00Z',
  lastSeen: '2026-12-02T00:00:00Z',
  numComments: 0,
  service: 'web' as const,
  status: 'resolved' as const,
}
const base = (over: Partial<ErrorStatus> = {}): ErrorStatus => ({
  counts: {
    firstSeen30d: 7,
    resolvedNow: 5,
    resolvedIn30d: { n: 4, complete: true },
    ignoredNow: 2,
    prs: { open: 1, merged: 3, closed: 0, unverified: 1 },
  },
  urgent: {
    episodes: 1,
    resolved: 1,
    faded: 0,
    ongoing: 0,
    unknown: 0,
    medianMs: 2 * 3_600_000,
    rows: [{ since: '2026-12-10T01:00:00Z', outcome: 'resolved', ms: 7_200_000, issue }],
  },
  done: [
    {
      id: '1',
      shortId: 'APP-1',
      title: '결제 오류',
      permalink: issue.permalink,
      service: 'web',
      status: 'resolved',
      relapsed: false,
      prs: [{ pr: 12, state: 'merged', at: '2026-12-10T03:00:00Z' }],
      prUnverified: false,
      analysisOnly: false,
      durationMs: 7_200_000,
      lastAt: '2026-12-10T03:00:00Z',
    },
    {
      id: '2',
      shortId: 'APP-2',
      title: '위조 의심',
      permalink: 'https://sentry.invalid/2',
      service: 'worker',
      status: 'resolved',
      relapsed: false,
      prs: [],
      prUnverified: true,
      analysisOnly: false,
      lastAt: '2026-12-09T03:00:00Z',
    },
  ],
  partial: false,
  missed: 0,
  generatedAt: '2026-12-20T05:05:00Z',
  ...over,
})

describe('ErrorsStatus', () => {
  it('지표 pill 과 PR 묶음을 보여준다', () => {
    render(<ErrorsStatus status={base()} />)
    expect(screen.getByText(/열림 1 · 머지 3 · 닫힘 0 · 미검증 1/)).toBeInTheDocument()
    expect(screen.getByText(/집계 14:05/)).toBeInTheDocument()
    expect(screen.queryByText(/일부만 집계/)).toBeNull()
  })

  it('검증된 PR 만 링크, 미검증은 링크 없음', () => {
    render(<ErrorsStatus status={base()} />)
    const link = screen.getByRole('link', { name: /PR #12/ })
    expect(link).toHaveAttribute('href', 'https://github.com/kaleos-platform/workdeck-app/pull/12')
    const row2 = screen.getByText('위조 의심').closest('tr')!
    expect(within(row2).getByText('미검증')).toBeInTheDocument()
    expect(within(row2).queryByRole('link', { name: /PR/ })).toBeNull()
  })

  it('부분 집계 한 줄', () => {
    render(<ErrorsStatus status={base({ partial: true, missed: 3 })} />)
    expect(screen.getByText('일부만 집계(3건 확인 못 함)')).toBeInTheDocument()
  })

  it('빈 상태', () => {
    render(
      <ErrorsStatus
        status={base({ done: [], urgent: { ...base().urgent, episodes: 0, rows: [] } })}
      />
    )
    expect(screen.getByText(/처리 완료된 오류가 없습니다/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '오류 목록 보기' })).toHaveAttribute(
      'href',
      '/admin/errors'
    )
  })

  it('오류 상태', () => {
    render(<ErrorsStatus status={null} />)
    expect(screen.getByText('처리 현황을 불러오지 못했습니다')).toBeInTheDocument()
  })
})

describe('ErrorsPageTabs', () => {
  it('현재 탭에 aria-current', () => {
    render(<ErrorsPageTabs active="status" />)
    expect(screen.getByRole('link', { name: '처리 현황' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('link', { name: '오류 목록' })).not.toHaveAttribute('aria-current')
    expect(screen.getByRole('link', { name: '오류 목록' })).toHaveAttribute('href', '/admin/errors')
  })
})
