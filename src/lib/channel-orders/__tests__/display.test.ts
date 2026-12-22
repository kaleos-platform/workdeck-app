import { overdueLabel, shortChannelName } from '../display'

describe('shortChannelName', () => {
  it.each([
    ['에이엠엘 스마트스토어(naver)', '에이엠엘 스마트스토어'],
    ['쿠팡 (coupang)', '쿠팡'],
    ['자사몰(cafe24)', '자사몰'],
    ['채널(한글)', '채널(한글)'],
    ['(naver)', '(naver)'],
    ['일반 채널', '일반 채널'],
  ])('%s → %s', (a, b) => expect(shortChannelName(a)).toBe(b))
})

describe('overdueLabel', () => {
  const now = '2026-12-16T05:00:00.000Z'
  const ago = (ms: number) => new Date(new Date(now).getTime() - ms).toISOString()
  it('1시간 미만(미래 포함)은 시간 숫자 없이', () => {
    expect(overdueLabel(ago(10 * 60_000), now)).toBe('출고 기한 지남')
    expect(overdueLabel(ago(-60_000), now)).toBe('출고 기한 지남')
  })
  it('1시간 이상 24시간 미만은 시간', () => {
    expect(overdueLabel(ago(3_600_000), now)).toBe('출고 기한 1시간 지남')
    expect(overdueLabel(ago(23 * 3_600_000 + 59 * 60_000), now)).toBe('출고 기한 23시간 지남')
  })
  it('24시간 이상은 일', () => {
    expect(overdueLabel(ago(86_400_000), now)).toBe('출고 기한 1일 지남')
    expect(overdueLabel(ago(3 * 86_400_000 + 5_000), now)).toBe('출고 기한 3일 지남')
  })
})
