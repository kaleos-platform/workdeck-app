import { applyBatchOutboundForBatch, DELETED_OPTION_MATCH_MESSAGE } from '../batch-outbound'
import { applyBatchOutbound } from '@/lib/inv/movement-processor'

jest.mock('@/lib/prisma', () => ({ prisma: {} }))
jest.mock('@/lib/inv/movement-processor', () => ({
  ...jest.requireActual('@/lib/inv/movement-processor'),
  applyBatchOutbound: jest.fn(),
}))

const order = { id: 'o', orderType: 'NORMAL', channelId: 'c', shippingMethod: { locationId: 'l' } }
const txWith = (lines: unknown[], exchangeOrders: unknown[] = []) => ({
  invMovement: { count: jest.fn().mockResolvedValue(0) },
  delOrderItem: { findMany: jest.fn().mockResolvedValue(lines) },
  delOrder: { findMany: jest.fn().mockResolvedValue(exchangeOrders) },
})

beforeEach(() => jest.clearAllMocks())

it('fulfillment 에 삭제 옵션이 있으면 묶음 전체를 막고 아무것도 차감하지 않는다', async () => {
  const tx = txWith([
    { optionId: 'ok', option: { deletedAt: null }, quantity: 3, fulfillments: [], order },
    {
      optionId: null,
      option: null,
      quantity: 1,
      fulfillments: [
        { optionId: 'ok', quantity: 2, option: { deletedAt: null } },
        { optionId: 'gone', quantity: 1, option: { deletedAt: new Date() } },
      ],
      order,
    },
  ])
  await expect(applyBatchOutboundForBatch(tx as never, 's', 'b', new Date(0))).rejects.toThrow(
    DELETED_OPTION_MATCH_MESSAGE
  )
  expect(applyBatchOutbound).not.toHaveBeenCalled()
})

it('직접 매칭 optionId 가 삭제 옵션이면 400 MovementError', async () => {
  const tx = txWith([
    { optionId: 'gone', option: { deletedAt: new Date() }, quantity: 4, fulfillments: [], order },
  ])
  await expect(
    applyBatchOutboundForBatch(tx as never, 's', 'b', new Date(0))
  ).rejects.toMatchObject({ status: 400, message: DELETED_OPTION_MATCH_MESSAGE })
  expect(applyBatchOutbound).not.toHaveBeenCalled()
})

it('활성 옵션·미매칭만 있으면 기존처럼 차감(미매칭은 제외)', async () => {
  const tx = txWith([
    { optionId: 'ok', option: { deletedAt: null }, quantity: 3, fulfillments: [], order },
    { optionId: null, option: null, quantity: 9, fulfillments: [], order },
  ])
  await applyBatchOutboundForBatch(tx as never, 's', 'b', new Date(0))
  expect(applyBatchOutbound).toHaveBeenCalledWith(
    tx,
    's',
    [{ optionId: 'ok', locationId: 'l', channelId: 'c', quantity: 3 }],
    new Date(0),
    'b'
  )
})

// ── 교환 재발송 ─────────────────────────────────────────────
const exOrder = { ...order, id: 'ex1', orderType: 'EXCHANGE' }
const exLine = (over: Record<string, unknown> = {}) => ({
  optionId: 'new',
  option: { deletedAt: null },
  quantity: 2,
  fulfillments: [],
  order: exOrder,
  ...over,
})
const exMeta = (over: Record<string, unknown> = {}) => ({
  id: 'ex1',
  channelId: 'c',
  originalOrderNumber: '2026120658753281',
  returnLocationId: 'own',
  returnOptionId: 'old',
  returnLocation: { type: 'OWN' },
  items: [{ quantity: 2, optionId: 'new', listingId: null, fulfillments: [] }],
  ...over,
})
const run = (tx: unknown) => applyBatchOutboundForBatch(tx as never, 's', 'b', new Date(0))
const called = () => (applyBatchOutbound as jest.Mock).mock.calls[0][2]

it('교환 OUTBOUND 는 일반과 분리 기록(reason·referenceId), 같은 옵션·위치·채널도 합치지 않는다', async () => {
  const tx = txWith(
    [
      { optionId: 'new', option: { deletedAt: null }, quantity: 3, fulfillments: [], order },
      exLine(),
    ],
    [exMeta({ returnLocationId: null, returnOptionId: null, returnLocation: null })]
  )
  await run(tx)
  expect(called()).toEqual([
    { optionId: 'new', locationId: 'l', channelId: 'c', quantity: 3 },
    {
      optionId: 'new',
      locationId: 'l',
      channelId: 'c',
      quantity: 2,
      reason: '교환 출고',
      referenceId: 'delOrder:ex1',
    },
  ])
})

it('자사 위치 회수: +수량 RETURN 이 같은 호출에 들어간다', async () => {
  await run(txWith([exLine()], [exMeta()]))
  expect(called()).toContainEqual({
    type: 'RETURN',
    optionId: 'old',
    locationId: 'own',
    channelId: 'c',
    quantity: 2,
    reason: '교환 회수 입고',
    referenceId: 'delOrder:ex1',
  })
})

it('출고 위치 없는 배송 방식이어도 RETURN 은 만들어진다', async () => {
  // outbound 조회(출고 위치 있는 품목)는 비어 있고, 교환 주문 조회에만 걸린다
  await run(txWith([], [exMeta()]))
  expect(called()).toEqual([expect.objectContaining({ type: 'RETURN', optionId: 'old' })])
})

it('THIRD_PARTY 위치·위치 없음이면 RETURN 이 없다', async () => {
  await run(txWith([exLine()], [exMeta({ returnLocation: { type: 'THIRD_PARTY' } })]))
  expect(called().some((i: { type?: string }) => i.type === 'RETURN')).toBe(false)
  jest.clearAllMocks()
  await run(
    txWith(
      [exLine()],
      [exMeta({ returnLocationId: null, returnOptionId: null, returnLocation: null })]
    )
  )
  expect(called().some((i: { type?: string }) => i.type === 'RETURN')).toBe(false)
})

it.each([
  ['원 주문번호 없음', { originalOrderNumber: null }],
  ['채널 없음', { channelId: null }],
  ['자사 회수인데 회수 상품 없음', { returnOptionId: null }],
  [
    '자사 회수인데 품목 2개',
    {
      items: [
        { quantity: 1, optionId: 'a', listingId: null, fulfillments: [] },
        { quantity: 1, optionId: 'b', listingId: null, fulfillments: [] },
      ],
    },
  ],
  [
    '자사 회수인데 판매채널 묶음(listing) 매칭',
    { items: [{ quantity: 1, optionId: null, listingId: 'L', fulfillments: [{ id: 'f' }] }] },
  ],
])('교환 검증 400: %s', async (_name, over) => {
  await expect(run(txWith([exLine()], [exMeta(over)]))).rejects.toMatchObject({ status: 400 })
  expect(applyBatchOutbound).not.toHaveBeenCalled()
})

it('교환 검증은 멱등 가드 뒤: 이미 기록됐으면 아무것도 안 한다', async () => {
  const tx = txWith([exLine()], [exMeta({ originalOrderNumber: null })])
  tx.invMovement.count.mockResolvedValue(1)
  await run(tx)
  expect(applyBatchOutbound).not.toHaveBeenCalled()
  expect(tx.delOrder.findMany).not.toHaveBeenCalled()
})
