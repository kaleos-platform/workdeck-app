import { buildExchangePatch } from '../order-edit-dialog'

const f = (orderType: 'NORMAL' | 'EXCHANGE', originalOrderNumber = '') => ({
  orderType,
  originalOrderNumber,
})

it('필드가 안 내려온 구버전 initial(undefined)에서 안 바꾸면 아무것도 보내지 않는다', () => {
  expect(buildExchangePatch({}, f('NORMAL'))).toEqual({})
})

it('교환 주문을 그대로 저장하면 유형을 보내지 않는다', () => {
  expect(buildExchangePatch(f('EXCHANGE', 'R1'), f('EXCHANGE', 'R1'))).toEqual({})
})

it('유형을 바꾸면 유형과 원 주문번호를 함께 보낸다', () => {
  expect(buildExchangePatch(f('NORMAL'), f('EXCHANGE', 'R1'))).toEqual({
    orderType: 'EXCHANGE',
    originalOrderNumber: 'R1',
  })
  expect(buildExchangePatch(f('EXCHANGE', 'R1'), f('NORMAL'))).toEqual({
    orderType: 'NORMAL',
    originalOrderNumber: null,
  })
})

it('원 주문번호만 고치면 그것만 보낸다', () => {
  expect(buildExchangePatch(f('EXCHANGE', 'R1'), f('EXCHANGE', 'R2'))).toEqual({
    originalOrderNumber: 'R2',
  })
})
