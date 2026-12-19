import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ErrorsTable, type ErrorRow, type Summary } from '../errors-table'

const mockPush = jest.fn()
const mockRefresh = jest.fn()
jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mockRefresh, push: mockPush }),
}))
const mockFetch = jest.fn()
jest.mock('@/lib/auth/mfa-client', () => ({
  fetchWithMfa: (...a: unknown[]) => mockFetch(...a),
  redirectIfMfaRequired: async () => false,
}))

const row = (over: Partial<ErrorRow>): ErrorRow => ({
  id: 'i',
  shortId: 'APP-1',
  title: 'Error',
  culprit: '',
  permalink: 'https://sentry.invalid/1',
  count: 1,
  userCount: 0,
  firstSeen: '2026-11-19T00:00:00Z',
  lastSeen: '2026-11-20T00:00:00Z',
  service: 'web',
  autofix: { kind: 'none' },
  triage: null,
  stage: 'unjudged',
  fixPending: false,
  fixRunnerAfter: false,
  fixUrgent: false,
  history: [],
  urgent: { active: false },
  ...over,
})
const rows = [
  row({
    id: 'a',
    shortId: 'APP-A',
    title: '나 오류',
    count: 5,
    userCount: 2,
    lastSeen: '2026-11-21T00:00:00Z',
  }),
  row({
    id: 'b',
    shortId: 'APP-B',
    title: '가 오류',
    count: 50,
    userCount: 1,
    lastSeen: '2026-11-23T00:00:00Z',
    service: 'worker',
  }),
  row({
    id: 'c',
    shortId: 'APP-C',
    title: '다 오류',
    count: 9,
    userCount: 3,
    lastSeen: '2026-11-22T00:00:00Z',
  }),
]
const summary: Summary = { total: 3, approval: 1, confirm: 2, ignore: 0, p1: 1 }
const props = {
  service: 'all' as const,
  stage: 'all' as const,
  summary,
  counts: { web: 2, worker: 1 },
  lastActivity: null,
}
const order = () => screen.getAllByRole('link', { name: /오류$/ }).map((a) => a.textContent)
const inTable = () => within(screen.getByRole('table'))
const head = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) })

it('기본은 받은 순서(사용자 많은 순)를 유지하고 컬럼을 눌러 정렬한다', () => {
  render(<ErrorsTable rows={rows} {...props} />)
  expect(order()).toEqual(['나 오류', '가 오류', '다 오류'])

  fireEvent.click(head('발생'))
  expect(order()).toEqual(['가 오류', '다 오류', '나 오류'])
  expect(screen.getByRole('columnheader', { name: /발생/ })).toHaveAttribute(
    'aria-sort',
    'descending'
  )
  fireEvent.click(head('발생'))
  expect(order()).toEqual(['나 오류', '다 오류', '가 오류'])

  fireEvent.click(head('사용자'))
  expect(order()).toEqual(['다 오류', '나 오류', '가 오류'])

  fireEvent.click(head('마지막'))
  expect(order()).toEqual(['가 오류', '다 오류', '나 오류'])

  fireEvent.click(head('오류'))
  expect(order()).toEqual(['가 오류', '나 오류', '다 오류'])
})

const ID = '20261125-070000-ab12-APP-1'
const SHA = '0123456789abcdef'
const approvalRow = row({
  id: 'r1',
  title: '승인 오류',
  count: 48,
  userCount: 3,
  firstSeen: new Date(Date.now() - 2.5 * 86_400_000).toISOString(),
  triage: { p: 'P1', cat: 'data-loss', act: 'fix', at: '2026-11-25T00:00:00Z' },
  autofix: {
    kind: 'ready',
    at: '2026-11-25T01:00:00Z',
    id: ID,
    sha: SHA,
    files: 2,
    lines: 14,
    verify: 'ok',
    review: 'approve',
  },
  stage: 'approval',
})

beforeEach(() => {
  mockPush.mockClear()
  mockFetch.mockReset()
})

it('요약 칩 개수를 보이고 누르면 URL 을 바꾼다', () => {
  render(<ErrorsTable rows={rows} {...props} />)
  expect(screen.getByRole('button', { name: '전체 3' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('button', { name: '확인 필요 2' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '승인 대기 1' }))
  expect(mockPush).toHaveBeenLastCalledWith('/admin/errors?stage=approval')
  fireEvent.click(screen.getByRole('button', { name: 'P1 1' }))
  expect(mockPush).toHaveBeenLastCalledWith('/admin/errors?priority=P1')
})

it('사람이 할 일(확인 필요·승인 대기)은 건수가 있으면 칩·배지·주 버튼으로 강조한다', () => {
  render(
    <ErrorsTable
      rows={[row({ id: 'c', title: '확인 오류', autofix: { kind: 'none' }, stage: 'confirm' })]}
      {...props}
      summary={{ ...props.summary, approval: 0 }}
    />
  )
  expect(screen.getByRole('button', { name: '확인 필요 2' }).className).toMatch(/amber/)
  expect(screen.getByRole('button', { name: '승인 대기 0' }).className).not.toMatch(/amber/)
  expect(screen.getByRole('button', { name: '제외 제안 0' }).className).not.toMatch(/amber/)
  expect(inTable().getByText('확인 필요', { selector: '[data-slot=badge]' }).className).toMatch(
    /amber/
  )
  // 주 행동은 채운 버튼, 제외는 테두리 버튼
  expect(screen.getByRole('button', { name: '분석 요청' }).className).not.toMatch(
    /(^| )border( |$)/
  )
  expect(screen.getByRole('button', { name: '제외' }).className).toMatch(/(^| )border( |$)/)
})

it('우선순위 배지와 근거 문장, 우선순위 정렬', () => {
  const p3 = row({
    id: 'p3',
    title: '낮은 오류',
    triage: { p: 'P3', cat: 'noise', act: 'ignore', at: '2026-11-25T00:00:00Z' },
    stage: 'ignore-suggested',
  })
  render(<ErrorsTable rows={[p3, approvalRow, row({ id: 'n', title: '없는 오류' })]} {...props} />)
  expect(inTable().getByText('P1 높음')).toBeInTheDocument()
  expect(inTable().getByText('P3 낮음')).toBeInTheDocument()
  expect(inTable().getByText('판단 전')).toBeInTheDocument()
  expect(screen.getByText(/^데이터 누락 · 3일간 48회 · 사용자 3명$/)).toBeInTheDocument()
  fireEvent.click(head('우선순위'))
  expect(order()).toEqual(['승인 오류', '낮은 오류', '없는 오류'])
})

it('검증 실패 ready 행은 검증 실패 배지만 있고 PR 올리기 버튼이 없다', () => {
  const bad = { ...approvalRow, autofix: { ...approvalRow.autofix, verify: 'fail' as const } }
  render(<ErrorsTable rows={[bad]} {...props} />)
  expect(screen.getAllByText('검증 실패').length).toBeGreaterThan(0)
  expect(screen.queryByRole('button', { name: 'PR 올리기' })).toBeNull()
})

const previewed = { ...approvalRow, preview: { id: ID, sha: SHA, issue: 12 } }

it('승인 대기 행은 PR 올리기로 id·sha 를 보낸다', async () => {
  mockFetch.mockResolvedValue({ ok: true, status: 200 })
  render(<ErrorsTable rows={[previewed]} {...props} />)
  fireEvent.click(screen.getByRole('button', { name: 'PR 올리기' }))
  await waitFor(() => expect(mockFetch).toHaveBeenCalled())
  expect(mockFetch.mock.calls[0][0]).toBe('/api/admin/errors/r1')
  expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({
    action: 'approve',
    id: ID,
    sha: SHA,
  })
})

it('미리보기가 있으면 표에 링크 아이콘, 시트에 수정안 보기 링크와 sha 를 보인다', () => {
  render(<ErrorsTable rows={[previewed]} {...props} />)
  const url = 'https://github.com/kaleos-platform/kaleos-ax-project/issues/12'
  expect(inTable().getByRole('link', { name: /수정안 보기/ })).toHaveAttribute('href', url)
  fireEvent.click(inTable().getByText('P1 높음'))
  expect(screen.getByRole('link', { name: '수정안 보기 (비공개 이슈 #12) ↗' })).toHaveAttribute(
    'href',
    url
  )
  expect(screen.getByText(`patch sha ${SHA}`)).toBeInTheDocument()
})

it('미리보기 없는 ready 는 수정안 내용 미게시 — PR 올리기 없이 수정 요청·제외', () => {
  render(<ErrorsTable rows={[approvalRow]} {...props} />)
  expect(inTable().getByText('수정안 내용 미게시')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'PR 올리기' })).toBeNull()
  expect(screen.getByRole('button', { name: '수정 요청' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '제외' })).toBeInTheDocument()
  fireEvent.click(inTable().getByText('P1 높음'))
  expect(
    screen.getByText('수정안 내용이 게시되지 않았습니다. [수정 요청]으로 다시 생성하세요')
  ).toBeInTheDocument()
})

describe('분석 실패 재시도 노출', () => {
  const failed = (reason: string, n = 1) =>
    row({
      id: 'f',
      title: '실패 오류',
      stage: 'analyze-failed',
      autofix: { kind: 'analyze-failed', reason },
      history: Array.from({ length: n }, (_, i) => ({
        at: `2026-12-17T0${i}:00:00Z`,
        kind: 'analyze-failed' as const,
        reason,
      })),
    })
  it('정보 부족은 다시 요청 없이 제외만', () => {
    render(<ErrorsTable rows={[failed('insufficient-no-context')]} {...props} />)
    expect(screen.queryByRole('button', { name: '다시 요청' })).toBeNull()
    expect(screen.getByRole('button', { name: '제외' })).toBeInTheDocument()
    fireEvent.click(inTable().getByText('분석 실패'))
    expect(screen.getByText(/다시 요청해도 결과가 같습니다 — 직접 확인 필요/)).toBeInTheDocument()
    expect(screen.getByText('정보 부족')).toBeInTheDocument()
  })
  it('안전 차단은 1회는 다시 요청, 2연속이면 숨기고 반복 실패 안내', () => {
    const { unmount } = render(
      <ErrorsTable rows={[failed('source-fragment-analysis-md', 1)]} {...props} />
    )
    expect(screen.getByRole('button', { name: '다시 요청' })).toBeInTheDocument()
    unmount()
    render(<ErrorsTable rows={[failed('source-fragment-analysis-md', 2)]} {...props} />)
    expect(screen.queryByRole('button', { name: '다시 요청' })).toBeNull()
    fireEvent.click(inTable().getByText('분석 실패'))
    expect(screen.getByText(/반복 실패 — 직접 확인 필요/)).toBeInTheDocument()
    expect(screen.getByText('source-fragment-analysis-md')).toBeInTheDocument()
  })
  it('일시 오류는 항상 다시 요청', () => {
    render(<ErrorsTable rows={[failed('analyze-timeout', 3)]} {...props} />)
    expect(screen.getByRole('button', { name: '다시 요청' })).toBeInTheDocument()
  })
})

it('preview-failed 는 수정 요청을 노출한다', () => {
  render(
    <ErrorsTable
      rows={[
        row({
          id: 'pf',
          title: '미리보기 실패',
          stage: 'failed',
          autofix: { kind: 'failed', reason: 'preview-failed' },
          history: [{ at: '2026-12-17T01:00:00Z', kind: 'failed', reason: 'preview-failed' }],
        }),
      ]}
      {...props}
    />
  )
  expect(screen.getByRole('button', { name: '수정 요청' })).toBeInTheDocument()
  fireEvent.click(inTable().getByText('실패'))
  expect(screen.getByText(/수정안을 비공개 이슈에 올리지 못했습니다/)).toBeInTheDocument()
})

it('행을 누르면 AI 판단·수정안 시트가 열린다', () => {
  render(<ErrorsTable rows={[previewed]} {...props} />)
  fireEvent.click(inTable().getByText('P1 높음'))
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  expect(screen.getByText('AI 판단')).toBeInTheDocument()
  expect(screen.getByText('수정안')).toBeInTheDocument()
  expect(screen.getByText('2개 파일 · 14줄')).toBeInTheDocument()
  expect(screen.getByText('코드는 PR에서 검토합니다')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Sentry에서 보기 ↗' })).toHaveAttribute(
    'target',
    '_blank'
  )
})

it('판단 전 행의 시트는 수정안 없이 안내만 보인다', () => {
  render(<ErrorsTable rows={[row({ id: 'n', title: '없는 오류' })]} {...props} />)
  fireEvent.click(inTable().getByText('판단 전'))
  expect(screen.getByText('아직 판단 전')).toBeInTheDocument()
  expect(screen.queryByText('수정안')).not.toBeInTheDocument()
})

describe('분석 요청 단계별 버튼', () => {
  const names = () => screen.queryAllByRole('button').map((b) => b.textContent)
  const rowButtons = () =>
    names().filter((n) =>
      ['분석 요청', '수정 요청', '제외', '제외 확정', '다시 요청'].includes(n ?? '')
    )
  const an = (autofix: ErrorRow['autofix'], stage: ErrorRow['stage']) =>
    row({ id: 'z', title: '분석 오류', autofix, stage })

  it('확인 필요 행: [분석 요청][제외], 시트에는 [수정 요청] 추가', () => {
    render(<ErrorsTable rows={[an({ kind: 'none' }, 'confirm')]} {...props} />)
    expect(rowButtons()).toEqual(['분석 요청', '제외'])
    fireEvent.click(inTable().getByText('판단 전'))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(rowButtons()).toEqual(['분석 요청', '수정 요청', '제외'])
  })

  it('자동 수정 불가 행: 주의 배지·사유, [분석 요청][수정 요청][제외], 시트에 고정 문구·위치', () => {
    render(
      <ErrorsTable
        rows={[
          an(
            {
              kind: 'failed',
              reason: 'blocked-label-path',
              loc: 'worker/src/a.ts:12',
              at: '2026-11-30T00:00:00Z',
            },
            'unfixable'
          ),
        ]}
        {...props}
        summary={{ ...summary, unfixable: 1 }}
      />
    )
    expect(rowButtons()).toEqual(['분석 요청', '수정 요청', '제외'])
    const badge = inTable().getByText('자동 수정 불가 · 수정 금지 경로')
    expect(badge.className).toMatch(/amber/)
    expect(screen.getByRole('button', { name: '자동 수정 불가 1' }).className).toMatch(/amber/)
    fireEvent.click(badge)
    expect(
      screen.getByText('로그 위치가 자동 수정 금지 경로(워커 등) — 사람이 직접 수정')
    ).toBeInTheDocument()
    expect(screen.getByText('worker/src/a.ts:12')).toBeInTheDocument()
  })

  it('분석 요청 → analyze 액션과 토스트 대상 호출', async () => {
    mockFetch.mockResolvedValue({ ok: true, status: 200 })
    render(<ErrorsTable rows={[an({ kind: 'none' }, 'confirm')]} {...props} />)
    fireEvent.click(screen.getByRole('button', { name: '분석 요청' }))
    await waitFor(() => expect(mockFetch).toHaveBeenCalled())
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ action: 'analyze' })
  })

  it('분석 요청됨 [제외] / 분석 중 버튼 없음 / 만료 [다시 요청] / 실패 [다시 요청][제외]', () => {
    const { rerender } = render(
      <ErrorsTable rows={[an({ kind: 'analyze-request' }, 'analyze-requested')]} {...props} />
    )
    expect(rowButtons()).toEqual(['제외'])
    rerender(
      <ErrorsTable
        rows={[an({ kind: 'analyzing', until: '2999-01-01T00:00:00Z' }, 'analyzing')]}
        {...props}
      />
    )
    expect(rowButtons()).toEqual([])
    rerender(
      <ErrorsTable
        rows={[an({ kind: 'analyzing', until: '2000-01-01T00:00:00Z' }, 'analyzing')]}
        {...props}
      />
    )
    expect(inTable().getByText('분석 중(만료)')).toBeInTheDocument()
    expect(rowButtons()).toEqual(['다시 요청'])
    rerender(<ErrorsTable rows={[an({ kind: 'analyze-failed' }, 'analyze-failed')]} {...props} />)
    expect(rowButtons()).toEqual(['다시 요청', '제외'])
  })

  it('분석 완료: 판정별 버튼과 이슈 링크 배지', () => {
    const done = (verdict: 'fix' | 'watch' | 'ignore') =>
      an(
        {
          kind: 'analyzed',
          verdict,
          conf: 'mid',
          auto: 'yes',
          issueNumber: 42,
          at: '2026-11-27T00:00:00Z',
        },
        'analyzed'
      )
    const { rerender } = render(<ErrorsTable rows={[done('fix')]} {...props} />)
    expect(rowButtons()).toEqual(['수정 요청', '제외'])
    const link = screen.getByRole('link', { name: '고칠 것 · 이슈 #42 ↗' })
    expect(link).toHaveAttribute(
      'href',
      'https://github.com/kaleos-platform/kaleos-ax-project/issues/42'
    )
    rerender(<ErrorsTable rows={[done('watch')]} {...props} />)
    expect(rowButtons()).toEqual(['제외'])
    expect(screen.getByRole('link', { name: '지켜볼 것 · 이슈 #42 ↗' })).toBeInTheDocument()
    rerender(<ErrorsTable rows={[done('ignore')]} {...props} />)
    expect(rowButtons()).toEqual(['제외 확정'])
    expect(screen.getByRole('link', { name: '무시 · 이슈 #42 ↗' })).toBeInTheDocument()
  })

  it('시트 「분석」 섹션: 판정·확신도·자동 수정·결과 링크', () => {
    render(
      <ErrorsTable
        rows={[
          an(
            {
              kind: 'analyzed',
              verdict: 'fix',
              conf: 'high',
              auto: 'no',
              issueNumber: 7,
              at: '2026-11-27T00:00:00Z',
            },
            'analyzed'
          ),
        ]}
        {...props}
      />
    )
    fireEvent.click(inTable().getByText('판단 전'))
    expect(screen.getByText('분석')).toBeInTheDocument()
    expect(screen.getByText('높음')).toBeInTheDocument()
    expect(screen.getByText('불가')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '이슈 #7 ↗' })).toBeInTheDocument()
  })
})

describe('모바일 행 목록', () => {
  it('행을 누르면 상세 Sheet 가 열리고 Sentry·PR 링크가 있다', () => {
    const prRow = row({
      id: 'pr1',
      title: 'PR 오류',
      stage: 'pr',
      autofix: { kind: 'pr', prUrl: 'https://github.example/o/r/pull/77' } as ErrorRow['autofix'],
    })
    render(<ErrorsTable rows={[prRow]} {...props} />)
    const list = screen.getByRole('list')
    fireEvent.click(within(list).getByRole('button', { name: /PR 오류/ }))
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByRole('link', { name: 'Sentry에서 보기 ↗' })).toHaveAttribute(
      'href',
      'https://sentry.invalid/1'
    )
    expect(dialog.getByRole('link', { name: 'PR #77 ↗' })).toHaveAttribute(
      'href',
      'https://github.example/o/r/pull/77'
    )
  })

  it('분석 단계 행은 Sheet 에 분석 이슈 링크가 있고 행 안에는 링크가 없다', () => {
    const analyzed = row({
      id: 'an1',
      title: '분석 오류',
      stage: 'analyzed',
      autofix: {
        kind: 'analyzed',
        issueNumber: 7,
        verdict: 'fix',
        conf: 'high',
        auto: 'no',
      } as ErrorRow['autofix'],
    })
    render(<ErrorsTable rows={[analyzed]} {...props} />)
    const list = screen.getByRole('list')
    expect(within(list).queryAllByRole('link')).toHaveLength(0)
    fireEvent.click(within(list).getByRole('button', { name: /분석 오류/ }))
    expect(
      within(screen.getByRole('dialog')).getByRole('link', { name: '이슈 #7 ↗' })
    ).toBeInTheDocument()
  })
})

describe('수정 요청 진행 표시', () => {
  const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString()

  it('분석 단계여도 수정 요청 대기면 정기 처리 안내를 보인다', () => {
    render(
      <ErrorsTable
        rows={[
          row({
            id: 'f',
            title: '대기 오류',
            stage: 'analyze-failed',
            autofix: { kind: 'analyze-failed', reason: 'insufficient-no-context' },
            fixPending: true,
            fixRequestAt: ago(1),
          }),
        ]}
        {...props}
      />
    )
    expect(
      inTable().getByText(/정기 처리 매일 04:30 시작 · 요청 건 우선, 한 번에 최대 3건/)
    ).toBeTruthy()
    expect(inTable().getByText(/다음 처리 약 \d+시간 뒤/)).toBeTruthy()
    expect(inTable().queryByText(/지연 —/)).toBeNull()
  })

  it('24시간 넘게 러너 메모가 없으면 지연 경고', () => {
    render(
      <ErrorsTable
        rows={[
          row({ id: 'd', stage: 'requested', fixPending: true, fixRequestAt: ago(25) }),
          row({
            id: 'e',
            shortId: 'APP-E',
            stage: 'requested',
            fixPending: true,
            fixRequestAt: ago(25),
            fixRunnerAfter: true,
          }),
        ]}
        {...props}
      />
    )
    expect(inTable().getAllByText('지연 — 러너 상태 확인 필요')).toHaveLength(1)
  })

  it('시트에 처리 이력과 분석 실패 사유를 보인다', () => {
    render(
      <ErrorsTable
        rows={[
          row({
            id: 'h',
            title: '이력 오류',
            stage: 'analyze-failed',
            autofix: { kind: 'analyze-failed', reason: 'insufficient-no-context' },
            history: [
              { at: '2026-12-14T01:00:00Z', kind: 'request' },
              { at: '2026-12-14T02:00:00Z', kind: 'analyze-request' },
              {
                at: '2026-12-14T02:10:00Z',
                kind: 'analyze-failed',
                reason: 'insufficient-no-context',
              },
            ],
          }),
        ]}
        {...props}
      />
    )
    fireEvent.click(screen.getAllByText('이력 오류')[0])
    expect(screen.getByRole('heading', { name: '처리 이력' })).toBeTruthy()
    const items = screen
      .getAllByRole('listitem')
      .filter((li) => /요청됨|분석 실패/.test(li.textContent ?? ''))
    expect(items.map((li) => li.textContent)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('요청됨'),
        expect.stringContaining('분석 요청됨'),
      ])
    )
    expect(screen.getAllByText(/제목·경로 정보가 없어 분석할 근거가 없음/).length).toBeGreaterThan(
      0
    )
  })
})

describe('긴급 칸', () => {
  const urgentRow = (over: Partial<ErrorRow> = {}) =>
    row({
      id: 'u',
      shortId: 'APP-U',
      title: '긴급 오류',
      userCount: 4,
      urgent: { active: true, since: '2026-11-20T00:30:00Z', by: 'runner' },
      ...over,
    })

  it('활성 긴급이 없으면 칸을 숨긴다', () => {
    render(<ErrorsTable rows={rows} {...props} />)
    expect(screen.queryByRole('region', { name: '긴급' })).toBeNull()
  })

  it('활성 긴급이면 칸과 버튼 3종, 행 배지를 보인다', () => {
    render(<ErrorsTable rows={[urgentRow()]} {...props} />)
    const panel = screen.getByRole('region', { name: '긴급' })
    expect(within(panel).getByText('긴급 (1)')).toBeInTheDocument()
    expect(within(panel).getByText(/사용자 4명 · 감지 09:30/)).toBeInTheDocument()
    for (const n of ['즉시 분석', '즉시 수정', '긴급 해제']) {
      expect(within(panel).getByRole('button', { name: n })).toBeInTheDocument()
    }
    expect(inTable().getByText('긴급')).toBeInTheDocument()
  })

  it('분석 기록이 있으면 즉시 분석을 숨긴다', () => {
    render(
      <ErrorsTable
        rows={[urgentRow({ autofix: { kind: 'analyzed' }, stage: 'analyzed' })]}
        {...props}
      />
    )
    expect(screen.queryByRole('button', { name: '즉시 분석' })).toBeNull()
  })

  it('수정 요청 대기면 즉시 수정 대신 대기 문구', () => {
    jest.useFakeTimers().setSystemTime(Date.parse('2026-11-20T03:00:00Z')) // 12:00 KST
    try {
      render(
        <ErrorsTable
          rows={[
            urgentRow({
              fixPending: true,
              fixUrgent: true,
              fixRequestAt: '2026-11-20T02:50:00Z',
            }),
          ]}
          {...props}
        />
      )
      expect(screen.queryByRole('button', { name: '즉시 수정' })).toBeNull()
      expect(screen.getByText('즉시 수정 대기 · 10분 안 시작')).toBeInTheDocument()
    } finally {
      jest.useRealTimers()
    }
  })

  it('긴급 요청이 24시간 지났거나 03:15~06:30 KST 면 정기 대기 문구', () => {
    for (const [now, req] of [
      ['2026-11-20T03:00:00Z', '2026-11-18T03:00:00Z'], // 만료
      ['2026-11-19T19:00:00Z', '2026-11-19T18:50:00Z'], // 04:00 KST 보호 구간
    ]) {
      jest.useFakeTimers().setSystemTime(Date.parse(now))
      try {
        const { unmount } = render(
          <ErrorsTable
            rows={[urgentRow({ fixPending: true, fixUrgent: true, fixRequestAt: req })]}
            {...props}
          />
        )
        expect(screen.getByText('정기 수정 대기(04:30)')).toBeInTheDocument()
        expect(screen.queryByText(/10분 안 시작/)).toBeNull()
        unmount()
      } finally {
        jest.useRealTimers()
      }
    }
  })

  it('일반 수정 요청 대기면 즉시 수정 버튼과 정기 대기 문구', () => {
    render(<ErrorsTable rows={[urgentRow({ fixPending: true })]} {...props} />)
    expect(screen.getByRole('button', { name: '즉시 수정' })).toBeInTheDocument()
    expect(screen.getByText('정기 수정 대기(04:30)')).toBeInTheDocument()
    expect(screen.queryByText(/10분 안 시작/)).toBeNull()
  })

  it.each([
    ['running', { autofix: { kind: 'running' } }],
    ['ready', { autofix: { kind: 'ready' } }],
    ['pr', { autofix: { kind: 'pr' } }],
    ['approval', { stage: 'approval' }],
  ] as const)('수정 진행·승인 대기(%s)면 즉시 수정 숨김', (_n, over) => {
    render(<ErrorsTable rows={[urgentRow(over as Partial<ErrorRow>)]} {...props} />)
    expect(screen.queryByRole('button', { name: '즉시 수정' })).toBeNull()
  })

  it('즉시 수정 → request-urgent 호출, 긴급 해제는 확인 후 urgent-clear', async () => {
    mockFetch.mockResolvedValue({ ok: true, status: 200 })
    render(<ErrorsTable rows={[urgentRow()]} {...props} />)
    fireEvent.click(screen.getByRole('button', { name: '즉시 수정' }))
    await waitFor(() => expect(mockFetch).toHaveBeenCalled())
    expect(JSON.parse(mockFetch.mock.calls.at(-1)![1].body)).toEqual({ action: 'request-urgent' })

    mockFetch.mockClear()
    await waitFor(() => expect(screen.getByRole('button', { name: '긴급 해제' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: '긴급 해제' }))
    expect(mockFetch).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByRole('button', { name: '해제' }))
    await waitFor(() => expect(mockFetch).toHaveBeenCalled())
    expect(JSON.parse(mockFetch.mock.calls.at(-1)![1].body)).toEqual({ action: 'urgent-clear' })
  })

  it('truncated 면 경고 문구', () => {
    render(<ErrorsTable rows={[urgentRow()]} {...props} urgentTruncated />)
    expect(screen.getByText('긴급 후보 일부만 확인')).toBeInTheDocument()
  })

  it('긴급이 아닌 행 상세에 긴급 지정 버튼', () => {
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) })
    render(
      <ErrorsTable
        rows={[
          row({ id: 'n', title: '평범', stage: 'confirm', lastSeen: new Date().toISOString() }),
        ]}
        {...props}
      />
    )
    fireEvent.click(within(screen.getByRole('list')).getByRole('button', { name: /평범/ }))
    fireEvent.click(screen.getByRole('button', { name: '긴급 지정' }))
    return waitFor(() =>
      expect(JSON.parse(mockFetch.mock.calls.at(-1)![1].body)).toEqual({ action: 'urgent' })
    )
  })

  it('24시간 넘게 재발 없는 행은 긴급 지정 대신 안내', () => {
    render(<ErrorsTable rows={[row({ id: 'q', title: '조용', stage: 'confirm' })]} {...props} />)
    fireEvent.click(within(screen.getByRole('list')).getByRole('button', { name: /조용/ }))
    expect(screen.queryByRole('button', { name: '긴급 지정' })).toBeNull()
    expect(
      screen.getByText('24시간 안에 발생한 오류만 긴급 지정할 수 있습니다')
    ).toBeInTheDocument()
  })
})
