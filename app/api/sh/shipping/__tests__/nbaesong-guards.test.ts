jest.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}))
jest.mock('@/lib/api-helpers', () => ({
  resolveDeckContext: jest.fn().mockResolvedValue({ space: { id: 'space-1' } }),
  errorResponse: (message: string, status: number) => ({
    status,
    json: async () => ({ error: message }),
  }),
}))
jest.mock('@/lib/prisma', () => ({
  prisma: {
    delBatch: { findUnique: jest.fn() },
    delOrder: { findUnique: jest.fn(), findMany: jest.fn() },
    delOrderItem: { findFirst: jest.fn() },
    invProductOption: { findFirst: jest.fn() },
    channelProductAlias: { upsert: jest.fn().mockResolvedValue({ id: 'alias-1' }) },
    channelProductAliasFulfillment: { deleteMany: jest.fn(), createMany: jest.fn() },
    productListing: { findFirst: jest.fn() },
    spaceCredential: { findUnique: jest.fn(), update: jest.fn() },
    $transaction: jest.fn(),
    $executeRaw: jest.fn(),
  },
}))
jest.mock('@/lib/sh/batch-delete', () => ({ deleteBatchWithMovements: jest.fn() }))
jest.mock('@/lib/sh/batch-outbound', () => ({
  applyBatchOutboundForBatch: jest.fn(),
  DELETED_OPTION_MATCH_MESSAGE:
    jest.requireActual('@/lib/sh/batch-outbound').DELETED_OPTION_MATCH_MESSAGE,
}))
jest.mock('@/lib/naver-commerce/nbaesong-sync', () => ({
  recomputeNbaesongOutbound: jest.fn().mockResolvedValue({}),
}))
jest.mock('@/lib/del/channel-import-parser', () => ({ parseWithMapping: jest.fn() }))
jest.mock('@/lib/del/encryption', () => ({ encryptOrderPii: jest.fn().mockReturnValue({}) }))
jest.mock('@/lib/del/resolve-order-items', () => ({
  loadItemResolver: jest.fn().mockResolvedValue((name: string, quantity: number) => ({
    name,
    quantity,
    optionId: null,
    listingId: null,
    fulfillments: [],
  })),
}))
jest.mock('@/lib/sh/xlsx-encryption', () => ({
  isEncryptedXlsx: () => false,
  decryptXlsxBuffer: jest.fn(),
  WrongPasswordError: class extends Error {},
}))

import { prisma } from '@/lib/prisma'
import { recomputeNbaesongOutbound } from '@/lib/naver-commerce/nbaesong-sync'
import { parseWithMapping } from '@/lib/del/channel-import-parser'
import { PATCH as _batchPatch, DELETE as _batchDelete } from '../batches/[batchId]/route'
import { PATCH as _orderPatch, DELETE as _orderDelete } from '../orders/[orderId]/route'
import { POST as _clonePost } from '../orders/[orderId]/clone/route'
import {
  PATCH as _itemPatch,
  DELETE as _itemDelete,
} from '../orders/[orderId]/items/[itemId]/route'
import { POST as _itemsPost } from '../orders/[orderId]/items/route'
import { PATCH as _matchPatch } from '../orders/[orderId]/items/[itemId]/match/route'
import { POST as _importPost } from '../import/route'

// 핸들러는 Response | undefined 를 돌려주므로 테스트에서는 단언으로 좁힌다.
const run =
  <A extends unknown[]>(fn: (...a: A) => Promise<Response | undefined>) =>
  async (...a: A) =>
    (await fn(...a))!
const batchPatch = run(_batchPatch)
const batchDelete = run(_batchDelete)
const orderPatch = run(_orderPatch)
const orderDelete = run(_orderDelete)
const clonePost = run(_clonePost)
const itemPatch = run(_itemPatch)
const itemDelete = run(_itemDelete)
const matchPatch = run(_matchPatch)
const importPost = run(_importPost)
const itemsPost = run(_itemsPost)

const db = prisma as unknown as Record<string, Record<string, jest.Mock>> & {
  $transaction: jest.Mock
}

const req = (body: unknown = {}) => ({ json: async () => body }) as never
const ctx = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) })
const NB_ORDER = 'N배송 자동 수집 주문은 변경할 수 없습니다'

beforeEach(() => {
  jest.clearAllMocks()
  db.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(prisma))
})

describe('N배송 묶음/주문 읽기전용', () => {
  test('batch PATCH/DELETE → 400', async () => {
    db.delBatch.findUnique.mockResolvedValue({
      spaceId: 'space-1',
      status: 'COMPLETED',
      source: 'NAVER_API',
    })
    const p = await batchPatch(req({ label: 'x' }), ctx({ batchId: 'b' }))
    const d = await batchDelete(req(), ctx({ batchId: 'b' }))
    expect(p.status).toBe(400)
    expect(d.status).toBe(400)
    expect((await d.json()).error).toBe('N배송 자동 수집 묶음은 변경할 수 없습니다')
  })

  test('order PATCH/DELETE/clone → 400', async () => {
    db.delOrder.findUnique.mockResolvedValue({
      spaceId: 'space-1',
      batch: { status: 'COMPLETED', source: 'NAVER_API' },
    })
    const c = ctx({ orderId: 'o' })
    for (const res of [
      await orderPatch(req({ memo: 'x' }), c),
      await orderDelete(req(), c),
      await clonePost(req(), c),
    ]) {
      expect(res.status).toBe(400)
      expect((await res.json()).error).toBe(NB_ORDER)
    }
  })

  test('item 추가 POST → 400', async () => {
    db.delOrder.findFirst = jest.fn().mockResolvedValue({
      id: 'o',
      spaceId: 'space-1',
      batch: { source: 'NAVER_API' },
    })
    const res = await itemsPost(req({ name: 'x', quantity: 1 }), ctx({ orderId: 'o' }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe(NB_ORDER)
  })

  test('item PATCH/DELETE → 400', async () => {
    db.delOrderItem.findFirst.mockResolvedValue({
      id: 'i',
      order: { spaceId: 'space-1', batch: { source: 'NAVER_API' } },
      fulfillments: [],
    })
    const c = ctx({ orderId: 'o', itemId: 'i' })
    expect((await itemPatch(req({ quantity: 2 }), c)).status).toBe(400)
    expect((await itemDelete(req(), c)).status).toBe(400)
  })
})

describe('N배송 매칭', () => {
  const item = (skuMappings: unknown) => ({
    id: 'i',
    name: '상품',
    quantity: 1,
    skuMappings,
    order: {
      id: 'o',
      spaceId: 'space-1',
      channelId: 'ch-nb',
      orderDate: new Date('2026-10-24T16:00:00.000Z'), // KST 10-25 01:00
      batch: { source: 'NAVER_API' },
      channel: { externalSource: 'naver_nbaesong:shop1' },
    },
  })
  const c = ctx({ orderId: 'o', itemId: 'i' })

  beforeEach(() => {
    db.invProductOption.findFirst.mockResolvedValue({
      id: 'opt-1',
      name: 'o',
      product: { id: 'p', name: 'p' },
    })
    db.delOrderItem.update = jest.fn()
    db.delOrderItemFulfillment = { deleteMany: jest.fn(), createMany: jest.fn() }
    db.spaceCredential.findUnique.mockResolvedValue({
      id: 'cred-1',
      config: {
        locationId: 'loc-1',
        stores: [
          { key: 'shop1', backfilledThrough: '2026-10-24' },
          { key: 'shop2', backfilledThrough: '2026-10-24' },
        ],
      },
    })
  })
  const bcNames = () =>
    db.channelProductAlias.upsert.mock.calls
      .map((a) => a[0].where.channelId_aliasName.aliasName)
      .filter((n: string) => n.startsWith('bc:'))
  const itemFulfillments = () => db.delOrderItemFulfillment.createMany.mock.calls.at(-1)?.[0].data

  test('alias 저장 시 그 스토어 커서만 null 로 되돌린다', async () => {
    db.delOrderItem.findFirst.mockResolvedValue(item(null))
    await matchPatch(req({ mode: 'option', optionId: 'opt-1' }), c)
    expect(db.spaceCredential.update).toHaveBeenCalledWith({
      where: { id: 'cred-1' },
      data: {
        config: {
          locationId: 'loc-1',
          stores: [
            { key: 'shop1', backfilledThrough: null },
            { key: 'shop2', backfilledThrough: '2026-10-24' },
          ],
        },
      },
    })
  })

  test('manual 1개 → bc: alias + 수량 × 피킹', async () => {
    db.delOrderItem.findFirst.mockResolvedValue({
      ...item([{ nsBarcode: 'NS9', pickingQuantityPerOrder: 3 }]),
      quantity: 2,
    })
    db.invProductOption.findMany = jest.fn().mockResolvedValue([{ id: 'opt-1' }])
    const res = await matchPatch(
      req({ mode: 'manual', fulfillments: [{ optionId: 'opt-1', quantity: 1 }] }),
      c
    )
    expect(res.status).toBe(200)
    expect(bcNames()).toEqual(['bc:ns9'])
    expect(itemFulfillments()).toEqual([{ orderItemId: 'i', optionId: 'opt-1', quantity: 6 }])
  })

  test('manual 2개 → bc: alias 없음', async () => {
    db.delOrderItem.findFirst.mockResolvedValue(
      item([{ nsBarcode: 'NS9', pickingQuantityPerOrder: 3 }])
    )
    db.invProductOption.findMany = jest.fn().mockResolvedValue([{ id: 'a' }, { id: 'b' }])
    await matchPatch(
      req({
        mode: 'manual',
        fulfillments: [
          { optionId: 'a', quantity: 1 },
          { optionId: 'b', quantity: 1 },
        ],
      }),
      c
    )
    expect(bcNames()).toEqual([])
  })

  test('listing 구성 1개 → bc: alias + 수량 × 피킹', async () => {
    db.delOrderItem.findFirst.mockResolvedValue(
      item([{ nsBarcode: 'NS7', pickingQuantityPerOrder: 3 }])
    )
    db.productListing.findFirst.mockResolvedValue({
      id: 'l1',
      searchName: 's',
      displayName: 'd',
      items: [{ optionId: 'opt-2', quantity: 1, option: { deletedAt: null } }],
    })
    await matchPatch(req({ mode: 'listing', listingId: 'l1' }), c)
    expect(bcNames()).toEqual(['bc:ns7'])
    expect(itemFulfillments()).toEqual([{ orderItemId: 'i', optionId: 'opt-2', quantity: 3 }])
  })

  test('saveAlias:false 여도 alias 강제 + 단일 skuMapping 이면 bc: alias + 재계산', async () => {
    db.delOrderItem.findFirst.mockResolvedValue(
      item([{ nsBarcode: 'NS123', pickingQuantityPerOrder: 3 }])
    )
    const res = await matchPatch(req({ mode: 'option', optionId: 'opt-1', saveAlias: false }), c)
    expect(res.status).toBe(200)
    const names = db.channelProductAlias.upsert.mock.calls.map(
      (a) => a[0].where.channelId_aliasName.aliasName
    )
    expect(names).toEqual(['상품', 'bc:ns123'])
    expect(itemFulfillments()).toEqual([{ orderItemId: 'i', optionId: 'opt-1', quantity: 3 }])
    expect(recomputeNbaesongOutbound).toHaveBeenCalledWith({
      spaceId: 'space-1',
      storeKey: 'shop1',
      channelId: 'ch-nb',
      locationId: 'loc-1',
      dayKst: '2026-10-25',
    })
  })

  test('skuMapping 2개면 bc: alias 없음', async () => {
    db.delOrderItem.findFirst.mockResolvedValue(item([{ nsBarcode: 'A' }, { nsBarcode: 'B' }]))
    await matchPatch(req({ mode: 'option', optionId: 'opt-1' }), c)
    const names = db.channelProductAlias.upsert.mock.calls.map(
      (a) => a[0].where.channelId_aliasName.aliasName
    )
    expect(names).toEqual(['상품'])
  })

  test('바코드 2개 모두 지정 → bc: alias 2개 + 바코드별 수량 × 피킹 + 커서 초기화', async () => {
    db.delOrderItem.findFirst.mockResolvedValue({
      ...item([
        { nsBarcode: 'NSA', pickingQuantityPerOrder: 1 },
        { nsBarcode: 'NSB', pickingQuantityPerOrder: 2 },
      ]),
      quantity: 2,
    })
    db.invProductOption.findMany = jest.fn().mockResolvedValue([{ id: 'a' }, { id: 'b' }])
    // mode 없이 barcodeOptions 만 보내도 '매칭 해제'로 오인하지 않는다
    const res = await matchPatch(
      req({
        barcodeOptions: [
          { nsBarcode: 'NSA', optionId: 'a' },
          { nsBarcode: 'NSB', optionId: 'b' },
        ],
      }),
      c
    )
    expect(res.status).toBe(200)
    expect(bcNames()).toEqual(['bc:nsa', 'bc:nsb'])
    const upserts = db.channelProductAlias.upsert.mock.calls.map((a) => a[0].update.optionId)
    expect(upserts).toEqual(['a', 'b'])
    expect(db.channelProductAliasFulfillment.createMany).not.toHaveBeenCalled()
    expect(itemFulfillments()).toEqual([
      { orderItemId: 'i', optionId: 'a', quantity: 2 },
      { orderItemId: 'i', optionId: 'b', quantity: 4 },
    ])
    expect(db.spaceCredential.update).toHaveBeenCalled()
    expect(recomputeNbaesongOutbound).toHaveBeenCalled()
  })

  test('바코드 일부만 지정 → 400, 저장 없음', async () => {
    db.delOrderItem.findFirst.mockResolvedValue(
      item([
        { nsBarcode: 'NSA', pickingQuantityPerOrder: 1 },
        { nsBarcode: 'NSB', pickingQuantityPerOrder: 1 },
      ])
    )
    db.invProductOption.findMany = jest.fn().mockResolvedValue([{ id: 'a' }])
    const res = await matchPatch(req({ barcodeOptions: [{ nsBarcode: 'NSA', optionId: 'a' }] }), c)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('모든 바코드에 옵션을 지정해 주세요')
    expect(db.channelProductAlias.upsert).not.toHaveBeenCalled()
  })

  test('바코드 매칭 — 다른 Space 옵션 → 400', async () => {
    db.delOrderItem.findFirst.mockResolvedValue(
      item([{ nsBarcode: 'NSA', pickingQuantityPerOrder: 1 }])
    )
    db.invProductOption.findMany = jest.fn().mockResolvedValue([])
    const res = await matchPatch(req({ barcodeOptions: [{ nsBarcode: 'NSA', optionId: 'x' }] }), c)
    expect(res.status).toBe(400)
    expect(db.channelProductAlias.upsert).not.toHaveBeenCalled()
  })

  test('바코드 없는 항목에 barcodeOptions → 400', async () => {
    db.delOrderItem.findFirst.mockResolvedValue(item(null))
    const res = await matchPatch(req({ barcodeOptions: [] }), c)
    expect(res.status).toBe(400)
  })

  test('clear → 400', async () => {
    db.delOrderItem.findFirst.mockResolvedValue(item(null))
    const res = await matchPatch(req({ mode: 'clear' }), c)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('N배송 자동 수집 주문은 매칭 해제할 수 없습니다')
  })
})

describe('삭제된 옵션 차단', () => {
  const manualItem = {
    id: 'i',
    name: '상품',
    quantity: 1,
    skuMappings: null,
    order: {
      id: 'o',
      spaceId: 'space-1',
      channelId: 'ch-1',
      orderDate: new Date('2026-12-01T00:00:00.000Z'),
      batch: { source: 'MANUAL' },
      channel: { externalSource: null },
    },
  }
  const c = ctx({ orderId: 'o', itemId: 'i' })

  test('option 매칭 — 삭제 옵션은 조회에서 제외 → 400', async () => {
    db.delOrderItem.findFirst.mockResolvedValue(manualItem)
    db.invProductOption.findFirst.mockResolvedValue(null)
    const res = await matchPatch(req({ mode: 'option', optionId: 'gone' }), c)
    expect(res.status).toBe(400)
    expect(db.invProductOption.findFirst.mock.calls[0][0].where).toEqual(
      expect.objectContaining({ id: 'gone', deletedAt: null })
    )
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  test('manual 매칭 — 삭제 옵션 포함 → 400', async () => {
    db.delOrderItem.findFirst.mockResolvedValue(manualItem)
    db.invProductOption.findMany = jest.fn().mockResolvedValue([])
    const res = await matchPatch(
      req({ mode: 'manual', fulfillments: [{ optionId: 'gone', quantity: 1 }] }),
      c
    )
    expect(res.status).toBe(400)
    expect(db.invProductOption.findMany.mock.calls[0][0].where).toEqual(
      expect.objectContaining({ deletedAt: null })
    )
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  test('barcode 매칭 — 옵션 조회에 deletedAt: null', async () => {
    db.delOrderItem.findFirst.mockResolvedValue({
      ...manualItem,
      skuMappings: [{ nsBarcode: 'NSA', pickingQuantityPerOrder: 1 }],
      order: { ...manualItem.order, batch: { source: 'NAVER_API' } },
    })
    db.invProductOption.findMany = jest.fn().mockResolvedValue([])
    const res = await matchPatch(
      req({ barcodeOptions: [{ nsBarcode: 'NSA', optionId: 'gone' }] }),
      c
    )
    expect(res.status).toBe(400)
    expect(db.invProductOption.findMany.mock.calls[0][0].where).toEqual(
      expect.objectContaining({ deletedAt: null })
    )
  })

  test('listing 매칭 — 구성에 삭제 옵션 → 400, 저장 없음', async () => {
    db.delOrderItem.findFirst.mockResolvedValue(manualItem)
    db.productListing.findFirst.mockResolvedValue({
      id: 'l1',
      searchName: 's',
      displayName: 'd',
      items: [
        { optionId: 'a', quantity: 1, option: { deletedAt: null } },
        { optionId: 'gone', quantity: 1, option: { deletedAt: new Date() } },
      ],
    })
    const res = await matchPatch(req({ mode: 'listing', listingId: 'l1' }), c)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('삭제된 옵션')
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  test('묶음 완료 — 채널 재고 차감 대상에 삭제 옵션 → 400, 차감 없음', async () => {
    db.delBatch.findUnique.mockResolvedValue({
      spaceId: 'space-1',
      status: 'DRAFT',
      source: 'MANUAL',
    })
    db.delBatch.update = jest.fn().mockResolvedValue({ id: 'b' })
    db.delOrderItem.findMany = jest.fn().mockResolvedValue([
      {
        id: 'good',
        listingId: 'l-good',
        quantity: 2,
        option: null,
        fulfillments: [{ option: { deletedAt: null } }],
        listing: { items: [] },
      },
      {
        id: 'bad',
        listingId: 'l-bad',
        quantity: 1,
        option: null,
        fulfillments: [],
        listing: { items: [{ option: { deletedAt: new Date() } }] },
      },
    ])
    db.channelStockMovement = { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn() }
    db.productListing.findMany = jest.fn().mockResolvedValue([{ id: 'l-good' }, { id: 'l-bad' }])
    db.productListing.update = jest.fn()
    const res = await batchPatch(req({ status: 'COMPLETED' }), ctx({ batchId: 'b' }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('삭제된 옵션이 매칭된 주문')
    expect(db.channelStockMovement.createMany).not.toHaveBeenCalled()
    expect(db.productListing.update).not.toHaveBeenCalled()
  })
})

describe('엑셀 import 중복 제외', () => {
  test('NAVER_API 로 이미 들어온 orderNumber 는 건너뛴다', async () => {
    db.delBatch.findUnique.mockResolvedValue({ spaceId: 'space-1', status: 'DRAFT' })
    db.delOrder.findMany.mockResolvedValue([{ orderNumber: 'ON-1' }])
    const mk = (n: string, row: number) => ({
      recipientName: 'a',
      phone: '1',
      address: 'x',
      orderDate: '2026-10-25',
      orderNumber: n,
      productName: 'p',
      productQuantity: 1,
      sourceRowNumber: row,
    })
    ;(parseWithMapping as jest.Mock).mockReturnValue({
      rows: [mk('ON-1', 2), mk('ON-2', 3)],
      errors: [],
    })
    const form = new Map<string, unknown>([
      ['file', { arrayBuffer: async () => new ArrayBuffer(8) }],
      ['batchId', 'b'],
      ['channelId', 'ch-rep'],
      ['columnMapping', '{}'],
    ])
    db.delOrder.create = jest.fn().mockResolvedValue({ id: 'new' })
    db.delOrderItem.create = jest.fn().mockResolvedValue({ id: 'it' })
    db.delOrder.findFirst = jest.fn().mockResolvedValue(null)
    const res = await importPost({ formData: async () => form } as never)
    const body = await res.json()
    expect(db.delOrder.findMany.mock.calls[0][0].where).toEqual({
      spaceId: 'space-1',
      orderNumber: { in: ['ON-1', 'ON-2'] },
      batch: { source: 'NAVER_API' },
      channel: { representativeChannelId: 'ch-rep' },
    })
    expect(body.created).toBe(1)
    expect(body.errors).toEqual([])
    expect(body.skippedCount).toBe(1)
    expect(body.skipped).toEqual([
      { rows: [2], orderNumber: 'ON-1', reason: 'N배송 자동 수집 주문' },
    ])
    expect(body).not.toHaveProperty('retryRows')
    expect(db.delOrder.create).toHaveBeenCalledTimes(1)
    expect(db.delOrder.create.mock.calls[0][0].data.orderNumber).toBe('ON-2')
  })
})
