import { createEmptyRow, type OrderRow } from '../registration-table'
import {
  getRegistrationRowValidation,
  isRegistrationRowComplete,
  parseExchangePrefill,
  type RegistrationChannel,
  type RegistrationLocation,
} from '../registration-validation'

const channels: RegistrationChannel[] = [
  {
    id: 'ch1',
    name: '스토어',
    requireOrderNumber: false,
    requirePayment: false,
    requireOrderDate: false,
  },
]
const locations: RegistrationLocation[] = [
  { id: 'own', name: '본사 창고', type: 'OWN' },
  { id: '3pl', name: '위킵 창고', type: 'THIRD_PARTY' },
]
const row = (over: Partial<OrderRow> = {}): OrderRow => ({
  tempId: 'temp-1',
  shippingMethodId: 'sm1',
  recipientName: '이름',
  phone: '010',
  address: '주소',
  postalCode: '',
  deliveryMessage: '',
  orderDate: '2026-12-20',
  channelId: 'ch1',
  orderNumber: '',
  paymentAmount: '0',
  items: [{ name: '텀블러', quantity: 1 }],
  memo: '',
  orderType: 'EXCHANGE',
  originalOrderNumber: 'P1',
  returnLocationId: '',
  returnOptionId: '',
  ...over,
})
const v = (r: OrderRow) => getRegistrationRowValidation(r, channels, locations)

describe('교환 행 검증', () => {
  it('일반 주문은 교환 필수값이 없다', () => {
    const r = row({ orderType: 'NORMAL', originalOrderNumber: '', returnLocationId: 'own' })
    expect(v(r)).toMatchObject({
      missingOriginalOrderNumber: false,
      missingReturnOption: false,
      returnItemsNotSingle: false,
    })
    expect(isRegistrationRowComplete(r, channels, locations)).toBe(true)
  })

  it('교환: 원 주문번호 필수', () => {
    expect(v(row({ originalOrderNumber: '  ' })).missingOriginalOrderNumber).toBe(true)
    expect(isRegistrationRowComplete(row({ originalOrderNumber: '' }), channels, locations)).toBe(
      false
    )
  })

  it('입고 안 함·3PL 위치는 회수 상품이 필요 없다', () => {
    expect(v(row()).missingReturnOption).toBe(false)
    expect(v(row({ returnLocationId: '3pl' })).missingReturnOption).toBe(false)
    expect(isRegistrationRowComplete(row({ returnLocationId: '3pl' }), channels, locations)).toBe(
      true
    )
  })

  it('자사 위치 회수는 회수 상품 필수', () => {
    expect(v(row({ returnLocationId: 'own' })).missingReturnOption).toBe(true)
    expect(isRegistrationRowComplete(row({ returnLocationId: 'own' }), channels, locations)).toBe(
      false
    )
    expect(
      isRegistrationRowComplete(
        row({ returnLocationId: 'own', returnOptionId: 'o1' }),
        channels,
        locations
      )
    ).toBe(true)
  })

  it('자사 회수는 상품 1개·판매채널 묶음 아님 — 서버 완료 검증과 같은 규칙', () => {
    const own = { returnLocationId: 'own', returnOptionId: 'o1' }
    expect(
      v(
        row({
          ...own,
          items: [
            { name: 'a', quantity: 1 },
            { name: 'b', quantity: 1 },
          ],
        })
      ).returnItemsNotSingle
    ).toBe(true)
    expect(
      v(row({ ...own, items: [{ name: 'a', quantity: 1, listingId: 'l1' }] })).returnItemsNotSingle
    ).toBe(true)
    expect(v(row(own)).returnItemsNotSingle).toBe(false)
    // 3PL·입고 안 함이면 품목 수 제한 없음
    expect(
      v(
        row({
          items: [
            { name: 'a', quantity: 1 },
            { name: 'b', quantity: 1 },
          ],
        })
      ).returnItemsNotSingle
    ).toBe(false)
  })
})

describe('parseExchangePrefill', () => {
  const q = (o: Record<string, string>) => new URLSearchParams(o)
  const ok = {
    exchange: '1',
    ch: 'ch1',
    orig: ' P1 ',
    name: '텀블러 그린',
    qty: '2',
    opt: 'opt_1',
    method: 'sm1',
  }
  const methods = [{ id: 'sm1' }]

  it('정상 값을 trim 해서 돌려준다', () => {
    expect(parseExchangePrefill(q(ok), channels, methods)).toEqual({
      channelId: 'ch1',
      originalOrderNumber: 'P1',
      name: '텀블러 그린',
      quantity: 2,
      optionId: 'opt_1',
      shippingMethodId: 'sm1',
    })
  })

  it('exchange=1 이 아니거나 채널이 목록에 없거나 원 주문번호가 없으면 null', () => {
    expect(parseExchangePrefill(q({ ...ok, exchange: '0' }), channels, methods)).toBeNull()
    expect(parseExchangePrefill(q({ ...ok, ch: 'zzz' }), channels, methods)).toBeNull()
    expect(parseExchangePrefill(q({ ...ok, orig: '  ' }), channels, methods)).toBeNull()
  })

  it('잘못된 qty 는 1, 잘못된 opt·method 는 비운다', () => {
    for (const qty of ['0', '1000', '-1', '1.5', 'abc', '']) {
      expect(parseExchangePrefill(q({ ...ok, qty }), channels, methods)?.quantity).toBe(1)
    }
    const bad = parseExchangePrefill(
      q({ ...ok, opt: 'a b;', method: 'unknown' }),
      channels,
      methods
    )
    expect(bad).toMatchObject({ optionId: '', shippingMethodId: '' })
  })

  it('긴 문자열은 자른다(name 200, orig 100)', () => {
    const r = parseExchangePrefill(
      q({ ...ok, name: 'n'.repeat(500), orig: 'o'.repeat(500) }),
      channels,
      methods
    )
    expect(r?.name).toHaveLength(200)
    expect(r?.originalOrderNumber).toHaveLength(100)
  })
})

describe('createEmptyRow 주문일자', () => {
  afterEach(() => jest.useRealTimers())
  it('KST 오늘 — UTC 로는 전날인 자정~오전 9시에도 KST 날짜', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-21T16:30:00.000Z')) // KST 12-22 01:30
    expect(createEmptyRow().orderDate).toBe('2026-12-22')
    jest.setSystemTime(new Date('2026-12-22T14:59:00.000Z')) // KST 12-22 23:59
    expect(createEmptyRow().orderDate).toBe('2026-12-22')
  })
})
