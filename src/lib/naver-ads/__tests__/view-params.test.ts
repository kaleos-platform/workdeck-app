/** @jest-environment node */
import {
  dateRange,
  overviewHref,
  parseSearchTermParams,
  parseViewParams,
  searchTermsHref,
} from '../view-params'

describe('parseViewParams / parseSearchTermParams', () => {
  it('기본값', () => {
    expect(parseViewParams({})).toEqual({ days: 30, brand: null })
    expect(parseSearchTermParams({})).toEqual({
      days: 30,
      brand: null,
      campaign: null,
      adgroup: null,
      q: '',
      page: 1,
      sort: 'cost',
      dir: 'desc',
    })
  })

  it('잘못된 days 는 30, 배열은 첫 값', () => {
    expect(parseViewParams({ days: '15' }).days).toBe(30)
    expect(parseViewParams({ days: 'abc' }).days).toBe(30)
    expect(parseViewParams({ days: ['7', '90'] }).days).toBe(7)
  })

  it('id 형식이 아니면 null', () => {
    for (const key of ['brand', 'campaign', 'adgroup'] as const) {
      expect(parseSearchTermParams({ [key]: 'cmp-a001' })[key]).toBe('cmp-a001')
      expect(parseSearchTermParams({ [key]: 'a b;--' })[key]).toBeNull()
      expect(parseSearchTermParams({ [key]: 'a'.repeat(65) })[key]).toBeNull()
    }
  })

  it('q 는 공백 제거 후 100자까지', () => {
    expect(parseSearchTermParams({ q: '  원피스  ' }).q).toBe('원피스')
    expect(parseSearchTermParams({ q: 'a'.repeat(101) }).q).toBe('a'.repeat(100))
  })

  it('page 는 1 이상 정수만', () => {
    for (const page of ['0', '-3', '2.5', 'x']) expect(parseSearchTermParams({ page }).page).toBe(1)
    expect(parseSearchTermParams({ page: '3' }).page).toBe(3)
  })

  it('sort', () => {
    expect(parseSearchTermParams({ sort: 'purchaseRoas:asc' })).toMatchObject({
      sort: 'purchaseRoas',
      dir: 'asc',
    })
    expect(parseSearchTermParams({ sort: 'cost' })).toMatchObject({ sort: 'cost', dir: 'desc' })
    expect(parseSearchTermParams({ sort: 'hack' })).toMatchObject({ sort: 'cost', dir: 'desc' })
  })
})

describe('dateRange', () => {
  it('UTC 19시의 어제는 KST 기준', () => {
    const r = dateRange(new Date('2027-01-01T19:30:00Z'), 7)
    expect(r.to).toBe('2027-01-01')
    expect(r.from).toBe('2026-12-26')
    expect(r.dates).toHaveLength(7)
    expect(r.dates[0]).toBe(r.from)
    expect(r.dates[6]).toBe(r.to)
  })
})

describe('링크', () => {
  it('기본값을 뺀다', () => {
    expect(overviewHref({ days: 30, brand: null })).toBe('/d/naver-ads')
    expect(searchTermsHref({ days: 7, adgroup: 'grp-1', q: '수분 크림', page: 1 })).toBe(
      '/d/naver-ads/search-terms?days=7&adgroup=grp-1&q=%EC%88%98%EB%B6%84+%ED%81%AC%EB%A6%BC'
    )
  })

  it('sort 는 한 파라미터로, 순서는 고정', () => {
    expect(searchTermsHref({ sort: 'cost', dir: 'desc' })).toBe('/d/naver-ads/search-terms')
    expect(searchTermsHref({ sort: 'cost', dir: 'asc' })).toBe(
      '/d/naver-ads/search-terms?sort=cost%3Aasc'
    )
    expect(
      searchTermsHref({
        page: 2,
        sort: 'clicks',
        dir: 'desc',
        q: 'a',
        adgroup: 'g',
        campaign: 'c',
        brand: 'b',
        days: 90,
      })
    ).toBe('/d/naver-ads/search-terms?days=90&brand=b&campaign=c&adgroup=g&q=a&sort=clicks&page=2')
  })
})
