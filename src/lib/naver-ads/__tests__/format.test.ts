import { count, DASH, mdLabel, pct, rate, won } from '../format'

describe('표기 함수', () => {
  it('null과 0이 다르게 나온다', () => {
    expect(won(null)).toBe(DASH)
    expect(won(0)).toBe('0원')
    expect(pct(null)).toBe(DASH)
    expect(pct(0)).toBe('0%')
    expect(count(null)).toBe(DASH)
    expect(count(0)).toBe('0')
  })

  it('천 단위·반올림·날짜 표기', () => {
    expect(won(1234567)).toBe('1,234,567원')
    expect(count(1234)).toBe('1,234')
    expect(pct(278.4)).toBe('278%')
    expect(rate(null)).toBe(DASH)
    expect(rate(0)).toBe('0.0%')
    expect(rate(1.857)).toBe('1.9%')
    expect(mdLabel('2027-01-01')).toBe('1월 1일')
  })
})
