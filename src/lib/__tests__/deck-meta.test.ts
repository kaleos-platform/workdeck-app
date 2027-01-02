import { getDeckHref, getDeckMeta } from '../deck-meta'
import { DECK_CATALOG_DEFAULTS } from '../billing/catalog-defaults'
import { DECK_PRICING_ROWS } from '../marketing/pricing-data'

it('getDeckHref: 별도 진입 경로가 있으면 쓰고 없으면 /d/<id>', () => {
  expect(getDeckHref('seller-hub')).toBe('/d/seller-ops')
  expect(getDeckHref('finance')).toBe('/d/finance')
  expect(getDeckHref('coupang-ads')).toBe('/d/coupang-ads')
})

it('getDeckMeta: 등록된 deck만 반환, workdeck·미등록은 null', () => {
  expect(getDeckMeta('finance')?.name).toBe('재무 관리')
  expect(getDeckMeta('workdeck')).toBeNull()
  expect(getDeckMeta('unknown')).toBeNull()
})

it('naver-ads: 메타·경로가 등록되고 준비중이며 가격표에는 없다', () => {
  expect(getDeckMeta('naver-ads')?.name).toBe('네이버 광고 관리')
  expect(getDeckHref('naver-ads')).toBe('/d/naver-ads')
  expect(DECK_CATALOG_DEFAULTS.find((d) => d.id === 'naver-ads')).toEqual({
    id: 'naver-ads',
    name: '네이버 광고 관리',
    monthlyPrice: 30000,
    released: false,
  })
  expect(DECK_PRICING_ROWS.some((r) => (r.slug as string) === 'naver-ads')).toBe(false)
})

it('company-admin: 메타·경로가 등록되고 준비중이며 가격표에는 없다', () => {
  expect(getDeckMeta('company-admin')?.name).toBe('회사 관리')
  expect(getDeckHref('company-admin')).toBe('/d/company-admin')
  expect(DECK_CATALOG_DEFAULTS.find((d) => d.id === 'company-admin')).toEqual({
    id: 'company-admin',
    name: '회사 관리',
    monthlyPrice: 30000,
    released: false,
  })
  expect(DECK_PRICING_ROWS.some((r) => (r.slug as string) === 'company-admin')).toBe(false)
})
