import {
  firstChargeAfterTrial,
  formatLockFrom,
  formatTrialUntil,
  purgeEligibleAt,
  retentionUntil,
  trialDaysLeft,
} from '../trial-days'

const midnight = new Date('2026-12-04T00:00:00+09:00')
const midday = new Date('2026-12-04T15:00:00+09:00')

describe('체험 종료 표기', () => {
  test('00:00 KST 종료는 마지막 이용일까지 / 잠김은 종료일부터', () => {
    expect(formatTrialUntil(midnight)).toBe('12월 3일까지')
    expect(formatLockFrom(midnight)).toBe('12월 4일부터')
  })

  test('하루 중간 종료는 시각을 붙인다', () => {
    expect(formatTrialUntil(midday)).toBe('12월 4일 15시까지')
    expect(formatLockFrom(midday)).toBe('12월 4일 15시부터')
    expect(formatTrialUntil(new Date('2026-12-04T15:30:00+09:00'))).toBe('12월 4일 15시 30분까지')
  })

  test('파기 예정일은 종료일(KST) + 30일', () => {
    expect(retentionUntil(midnight)).toBe('1월 3일')
    expect(retentionUntil(midday)).toBe('1월 3일')
  })

  test('파기 가능 시각은 마지막 보관일 다음 날 00:00 KST', () => {
    expect(purgeEligibleAt(midnight).toISOString()).toBe(
      new Date('2027-01-04T00:00:00+09:00').toISOString()
    )
    const noon = new Date('2026-11-27T15:00:00+09:00')
    expect(retentionUntil(noon)).toBe('12월 27일')
    expect(purgeEligibleAt(noon).toISOString()).toBe(
      new Date('2026-12-28T00:00:00+09:00').toISOString()
    )
  })
})

describe('남은 날·첫 결제일', () => {
  test('남은 날은 마지막 이용일 기준 KST 날짜 차이', () => {
    const now = new Date('2026-12-01T09:30:00+09:00')
    expect(trialDaysLeft(midnight.getTime(), now.getTime())).toBe(2)
    expect(trialDaysLeft(midday.getTime(), now.getTime())).toBe(3)
  })

  test('첫 결제일: 09:00 KST 이전 종료는 같은 날, 이후 종료는 다음 날', () => {
    const kstDate = (iso: string) =>
      new Date(new Date(firstChargeAfterTrial(iso)).getTime() + 9 * 3600000)
        .toISOString()
        .slice(0, 10)
    expect(kstDate('2026-12-04T08:00:00+09:00')).toBe('2026-12-04')
    expect(kstDate('2026-12-04T10:00:00+09:00')).toBe('2026-12-05')
    expect(kstDate('2026-12-04T00:00:00+09:00')).toBe('2026-12-04')
  })
})
