import { getDeckHref, getDeckMeta } from '../deck-meta'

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
