import {
  DEFAULT_PRODUCT_LIST_QUERY,
  buildProductListQuery,
  getProductDetailHrefFromList,
  getProductListReturnHref,
  parseProductListQuery,
} from '@/lib/sh/product-list-query'

const LIST = '/d/seller-ops/products/list'

describe('product-list-query', () => {
  it('기본값은 쿼리에서 생략한다', () => {
    expect(buildProductListQuery(DEFAULT_PRODUCT_LIST_QUERY)).toBe('')
    expect(buildProductListQuery({ ...DEFAULT_PRODUCT_LIST_QUERY, q: '   ' })).toBe('')
  })

  it('상태 ↔ 쿼리 왕복', () => {
    const state = { q: '양말 세트', group: 'g1', brand: 'none', status: 'all' as const, page: 3 }
    const qs = buildProductListQuery(state)
    expect(qs).toBe('q=%EC%96%91%EB%A7%90+%EC%84%B8%ED%8A%B8&brand=none&group=g1&status=all&page=3')
    expect(parseProductListQuery(new URLSearchParams(qs))).toEqual(state)
  })

  it('빈 쿼리는 기본값', () => {
    expect(parseProductListQuery(new URLSearchParams(''))).toEqual(DEFAULT_PRODUCT_LIST_QUERY)
  })

  it.each(['0', '-2', 'abc', '1.5', '1e400', ''])('잘못된 page=%s 는 1', (page) => {
    expect(parseProductListQuery(new URLSearchParams({ page })).page).toBe(1)
  })

  it.each(['active', 'DELETED', ''])('잘못된 status=%s 는 ACTIVE', (status) => {
    expect(parseProductListQuery(new URLSearchParams({ status })).status).toBe('ACTIVE')
  })

  it('상세 이동 주소: 기본 목록이면 쿼리 없음, 아니면 list 파라미터', () => {
    expect(getProductDetailHrefFromList('p1', '')).toBe('/d/seller-ops/products/p1')
    const href = getProductDetailHrefFromList('p1', 'q=a&page=2')
    expect(href).toBe('/d/seller-ops/products/p1?list=q%3Da%26page%3D2')
    const back = new URL(href, 'http://x').searchParams.get('list')
    expect(getProductListReturnHref(back)).toBe(`${LIST}?q=a&page=2`)
  })

  it.each([
    [null, LIST],
    ['', LIST],
    ['https://evil.com', LIST],
    ['//evil.com', LIST],
    ['/d/other?x=1', LIST],
    ['next=https://evil.com&q=a', `${LIST}?q=a`],
    ['status=INACTIVE&page=zz', `${LIST}?status=INACTIVE`],
  ])('복귀 주소는 항상 목록 경로: %s', (raw, expected) => {
    expect(getProductListReturnHref(raw)).toBe(expected)
  })
})
