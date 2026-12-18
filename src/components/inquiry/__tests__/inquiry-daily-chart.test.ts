import { dailyChartSummary } from '../inquiry-daily-chart'

const days = (n: number[]) =>
  n.map((received, i) => ({ date: `2026-12-${String(i + 1).padStart(2, '0')}`, received }))

describe('dailyChartSummary', () => {
  it('총건수와 가장 많은 날을 말한다', () => {
    expect(dailyChartSummary(days([1, 2, 4, 5]))).toBe(
      '최근 30일 접수 12건, 가장 많은 날 12월 4일 5건'
    )
  })
  it('0건', () => {
    expect(dailyChartSummary(days([0, 0]))).toBe('최근 30일 접수 0건')
  })
})
