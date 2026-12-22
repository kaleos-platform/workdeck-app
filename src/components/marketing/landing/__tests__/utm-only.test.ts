import { isUtmVisible } from '../utm-only'

describe('isUtmVisible', () => {
  const until = '2027-01-19T00:00:00+09:00'

  it('utm_source가 다르거나 없으면 숨긴다', () => {
    expect(isUtmVisible('', 'opening')).toBe(false)
    expect(isUtmVisible('?utm_source=naver', 'opening')).toBe(false)
  })

  it('until이 없으면 utm만 맞으면 보인다', () => {
    expect(isUtmVisible('?utm_source=opening', 'opening')).toBe(true)
  })

  it('KST 1월 18일 23:59까지 보이고 1월 19일 0시부터 숨긴다', () => {
    const at = (iso: string) => Date.parse(iso)
    expect(
      isUtmVisible('?utm_source=opening', 'opening', until, at('2027-01-18T23:59:59+09:00'))
    ).toBe(true)
    expect(
      isUtmVisible('?utm_source=opening', 'opening', until, at('2027-01-19T00:00:00+09:00'))
    ).toBe(false)
  })
})
