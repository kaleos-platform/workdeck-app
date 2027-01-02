import { rankSimilarItems } from '../knowledge-similar'

const item = (id: string, question: string, answer: string, brandId: string | null = null) => ({
  id,
  question,
  answer,
  brandId,
})
const items = [
  item('period', '배송 기간', '결제 후 평일 2~3일 안에 도착해요.'),
  item('address', '배송지 변경', '출고 전까지 배송지를 바꿀 수 있어요.'),
  item('tax', '세금계산서', '매월 10일에 발행해요.'),
]
const ids = (r: { id: string }[]) => r.map((i) => i.id)

it('겹침이 많은 순으로 고른다', () => {
  expect(ids(rankSimilarItems('배송지 변경은 출고 후에도 가능한가요?', items, null))).toEqual([
    'address',
  ])
  expect(ids(rankSimilarItems('제주 배송 기간을 묻는 문의', items, null))[0]).toBe('period')
})

it('기준 미만은 뺀다 — 흔한 말이나 한 조각만 겹치면 안 고른다', () => {
  expect(rankSimilarItems('환불 기간을 묻는 고객 문의', items, null)).toEqual([])
  expect(rankSimilarItems('로그인 비밀번호 재설정 방법 문의', items, null)).toEqual([])
  expect(rankSimilarItems('', items, null)).toEqual([])
})

it('문의 브랜드와 공통 항목만 보고, limit 까지만', () => {
  const branded = [
    item('common', '배송 기간', '2일'),
    item('mine', '배송 기간', '3일', 'b1'),
    item('other', '배송 기간', '4일', 'b2'),
  ]
  expect(ids(rankSimilarItems('배송 기간', branded, 'b1'))).toEqual(['common', 'mine'])
  expect(ids(rankSimilarItems('배송 기간', branded, null))).toEqual(['common'])
  expect(rankSimilarItems('배송 기간', branded, 'b1', 1)).toHaveLength(1)
})
