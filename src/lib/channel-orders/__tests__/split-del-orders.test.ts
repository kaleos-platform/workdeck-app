import { judge } from '../reconcile'
import { delOrderWhere, splitDelOrders } from '../reconcile-run'

const base = {
  orderDate: new Date('2026-12-06T00:00:00.000Z'),
  batch: { status: 'COMPLETED' as const },
  items: [{ quantity: 1, optionId: 'o1', listingId: null }],
}
const row = (over: Record<string, unknown>) => ({
  orderNumber: 'N1',
  channelId: 'ch1',
  orderType: 'NORMAL' as const,
  originalOrderNumber: null,
  ...base,
  ...over,
})

it('교환 DelOrder 는 excel(A·C·D·B 입력)에서 빠지고 exchanges 로만 간다', () => {
  const { excel, exchanges } = splitDelOrders(
    [
      row({ orderNumber: 'N1' }),
      row({
        orderNumber: '3517942342',
        orderType: 'EXCHANGE',
        originalOrderNumber: ' 2026120658753281 ',
        items: [
          { quantity: 1, optionId: null, listingId: null },
          { quantity: 2, optionId: null, listingId: null },
        ],
      }),
    ],
    'ch1'
  )
  expect(excel.map((e) => e.orderNumber)).toEqual(['N1'])
  expect(exchanges).toEqual([{ ref: '2026120658753281', qty: 3 }])
})

it('주문번호 없는 교환도 exchanges 로 읽힌다 / 원 주문번호 없으면 건너뜀', () => {
  const { excel, exchanges } = splitDelOrders(
    [
      row({ orderNumber: null, orderType: 'EXCHANGE', originalOrderNumber: 'R1' }),
      row({ orderNumber: null, orderType: 'EXCHANGE', originalOrderNumber: null }),
      row({ orderNumber: null }),
    ],
    'ch1'
  )
  expect(excel).toEqual([])
  expect(exchanges).toEqual([{ ref: 'R1', qty: 1 }])
})

it('다른 채널·채널 미지정 교환은 exchanges 에서 제외', () => {
  const { exchanges } = splitDelOrders(
    [
      row({ orderType: 'EXCHANGE', originalOrderNumber: 'R1', channelId: 'other' }),
      row({ orderType: 'EXCHANGE', originalOrderNumber: 'R2', channelId: null }),
    ],
    'ch1'
  )
  expect(exchanges).toEqual([])
})

it('교환만 있으면 judge 에서 A(채널 주문에 없음)가 생기지 않는다', () => {
  const rows = [
    row({ orderNumber: '3517942342', orderType: 'EXCHANGE', originalOrderNumber: 'R1' }),
  ]
  const now = new Date('2026-12-07T00:00:00.000Z')
  const window = {
    from: new Date('2026-12-05T15:00:00.000Z'),
    to: new Date('2026-12-06T15:00:00.000Z'),
  }
  const input = { now, window, obs: [], scan: [], rule: { field: 'externalOrderId' as const } }
  const asNormal = rows.map((r) => ({ ...r, orderType: 'NORMAL' as const }))
  // 대조군: 일반 주문이면 A 가 생기는 입력
  expect(judge({ ...input, excel: splitDelOrders(asNormal, 'ch1').excel }).A).toHaveLength(1)
  expect(judge({ ...input, excel: splitDelOrders(rows, 'ch1').excel }).A).toHaveLength(0)
})

it('delOrder where: 채널 OR 과 주문번호 OR 을 AND 로 묶고 spaceId·MANUAL 유지', () => {
  const where = delOrderWhere('space1', 'ch1', new Date('2026-12-20T00:00:00.000Z'))
  expect(where.spaceId).toBe('space1')
  expect(where.batch).toEqual({ source: 'MANUAL' })
  expect(where.AND).toEqual([
    { OR: [{ channelId: 'ch1' }, { channelId: null }] },
    { OR: [{ orderNumber: { not: null } }, { orderType: 'EXCHANGE' }] },
  ])
  expect(where).not.toHaveProperty('OR')
  expect(where).not.toHaveProperty('orderNumber')
})
