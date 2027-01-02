import { render, screen } from '@testing-library/react'
import { cloneElement, type ReactElement } from 'react'
import type { DailyPoint } from '@/lib/naver-ads/overview-core'
import { chartSummary, DailyChart, hatchRanges, toChartData } from '../daily-chart'

// jsdom 은 크기가 0 이라 고정 크기를 넣는다
jest.mock('recharts', () => ({
  ...jest.requireActual('recharts'),
  ResponsiveContainer: ({ children }: { children: ReactElement }) =>
    cloneElement(children as ReactElement<{ width: number; height: number }>, {
      width: 600,
      height: 200,
    }),
}))

let mobile = false
beforeEach(() => {
  mobile = false
})
beforeAll(() => {
  window.matchMedia = jest.fn(() => ({
    matches: mobile,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  })) as unknown as typeof window.matchMedia
})

const day = (
  date: string,
  state: DailyPoint['state'],
  cost: number | null,
  extra: Partial<DailyPoint> = {}
): DailyPoint => ({ date, state, cost, purchaseAmount: cost, purchaseRoas: null, ...extra })

const four = [
  day('2026-12-01', 'DATA', 0),
  day('2026-12-02', 'ZERO', 0),
  day('2026-12-03', 'OFF', null),
  day('2026-12-04', 'UNKNOWN', null),
]

it('0과 없음의 막대 값이 다르다', () => {
  expect(toChartData(four)).toMatchObject([
    { cost: 0, unknown: false, note: null, roas: null },
    { cost: 0, unknown: false, note: '광고비·구매 0(노출 수 미확인)', roas: null },
    { cost: null, unknown: false, note: '노출 없음', roas: null },
    { cost: null, unknown: true, note: '수집되지 않은 날', roas: null },
  ])
})

it('일부 계정·보관 시작 전 문구', () => {
  const notes = toChartData([
    day('2026-12-01', 'UNKNOWN', null, { partial: true }),
    day('2026-12-02', 'UNKNOWN', null, { before: true }),
    day('2026-12-03', 'UNKNOWN', null, { partial: true, before: true }),
  ]).map((d) => d.note)
  expect(notes).toEqual(['일부 계정 수집 안 됨', '보관 시작 전', '일부 계정 보관 시작 전'])
})

it('차트 요약은 ZERO 를 어느 쪽에도 세지 않는다', () => {
  const days = Array.from({ length: 30 }, (_, i) => {
    const date = `2026-12-${String(i + 1).padStart(2, '0')}`
    if (i === 0) return day(date, 'DATA', 1234000)
    if (i < 3) return day(date, 'UNKNOWN', null)
    if (i < 8) return day(date, 'OFF', null)
    return day(date, 'ZERO', 0)
  })
  expect(chartSummary(days)).toBe(
    '12월 1일~12월 30일 광고비 합계 1,234,000원, 수집 안 된 날 2일, 노출 없는 날 5일'
  )
})

it('전부 수집 전이면 합계는 —, 보관 시작 전은 따로', () => {
  expect(chartSummary([day('2026-12-01', 'UNKNOWN', null, { before: true })])).toBe(
    '12월 1일~12월 1일 광고비 합계 —, 수집 안 된 날 0일, 노출 없는 날 0일, 보관 시작 전 1일'
  )
})

it('role=img, 범례, 0 은 막대·없음은 빈칸·수집 안 됨은 빗금', () => {
  const { container } = render(<DailyChart daily={four} />)
  expect(screen.getByRole('img')).toHaveAttribute('aria-label', chartSummary(four))
  for (const text of ['▨ 수집 안 됨', '빈칸 노출 없음', '낮은 막대 0원'])
    expect(screen.getByText(text, { exact: false })).toBeInTheDocument()
  expect(container.querySelectorAll('.recharts-bar-rectangle path')).toHaveLength(2)
  expect(container.querySelectorAll('.recharts-reference-area path')).toHaveLength(1)
})

it('소액 광고비도 0원 막대보다 낮아지지 않는다', () => {
  const { container } = render(
    <DailyChart daily={[day('2026-12-01', 'DATA', 1), day('2026-12-02', 'DATA', 1_000_000)]} />
  )
  const [small] = container.querySelectorAll('.recharts-bar-rectangle path')
  expect(Number(small.getAttribute('height'))).toBeGreaterThanOrEqual(2)
})

const series = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    day(new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10), 'DATA', 1000, {
      purchaseRoas: 100,
    })
  )

it('빗금은 이웃한 UNKNOWN 을 한 구간으로 묶는다', () => {
  const data = toChartData(
    ['UNKNOWN', 'UNKNOWN', 'DATA', 'UNKNOWN'].map((state, i) =>
      day(`2026-12-0${i + 1}`, state as DailyPoint['state'], null)
    )
  )
  expect(hatchRanges(data)).toEqual([
    { x1: '2026-12-01', x2: '2026-12-02' },
    { x1: '2026-12-04', x2: '2026-12-04' },
  ])
})

it.each([
  [90, 1],
  [91, 0],
])('%i일이면 선의 점 묶음 %i개', (n, dots) => {
  const { container } = render(<DailyChart daily={series(n)} />)
  expect(container.querySelectorAll('.recharts-line-dots')).toHaveLength(dots)
})

it('모바일은 마지막 14일만 그리고 요약은 전체 기간', () => {
  mobile = true
  const daily = series(30)
  const { container } = render(<DailyChart daily={daily} />)
  expect(screen.getByText('마지막 14일만 표시')).toBeInTheDocument()
  expect(container.querySelectorAll('.recharts-bar-rectangle path')).toHaveLength(14)
  expect(screen.getByRole('img')).toHaveAttribute('aria-label', chartSummary(daily))
})

it.each([
  [true, 14],
  [false, 30],
])('모바일=%s %i일이면 14일 안내가 없다', (isMobile, n) => {
  mobile = isMobile
  render(<DailyChart daily={series(n)} />)
  expect(screen.queryByText('마지막 14일만 표시')).toBeNull()
})
