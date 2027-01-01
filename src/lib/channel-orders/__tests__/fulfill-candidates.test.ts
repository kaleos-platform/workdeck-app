/** @jest-environment node */
jest.mock('@/lib/prisma', () => ({
  prisma: {
    channelOrderLine: { findMany: jest.fn().mockResolvedValue([]) },
    delOrder: { findMany: jest.fn().mockResolvedValue([]) },
    channelProductAlias: { findMany: jest.fn().mockResolvedValue([]) },
    productListing: { findMany: jest.fn().mockResolvedValue([]) },
    invProductOption: { findMany: jest.fn().mockResolvedValue([]) },
  },
}))

import { prisma } from '@/lib/prisma'
import { normalizeAlias } from '@/lib/sh/product-matching'
import { planFulfillment, type FulfillLine, type ManualOrder } from '../fulfill-candidates'
import { loadFulfillPreview } from '../reconcile-run'

// 2027-01-07(목) 14:00 KST
const NOW = new Date('2027-01-07T05:00:00.000Z')
const PAID = new Date('2027-01-05T01:00:00.000Z')

const line = (key: string, orderId: string, extra: Partial<FulfillLine> = {}): FulfillLine => ({
  key,
  orderId,
  status: 'PAYED',
  claimStatus: null,
  paidAt: PAID,
  trackingNumber: null,
  dispatchedAt: null,
  deliveryKind: 'NORMAL',
  parts: [{ optionId: 'A', quantity: 1 }],
  ...extra,
})
const manual = (
  id: string,
  orderNumber: string | null,
  extra: Partial<ManualOrder> = {}
): ManualOrder => ({
  id,
  orderNumber,
  channelLinked: true,
  orderDate: PAID,
  parts: [{ optionId: 'A', quantity: 1 }],
  ...extra,
})
const parts = (a: number, b: number) => [
  { optionId: 'A', quantity: a },
  { optionId: 'B', quantity: b },
]
const plan = (
  lines: FulfillLine[],
  m: ManualOrder[] = [],
  adapter: 'naver' | 'coupang' | 'cafe24' = 'naver'
) =>
  planFulfillment({
    adapter,
    rule: { field: 'externalOrderId' },
    lines,
    manual: m,
    now: NOW,
  })

describe('planFulfillment', () => {
  it('분할 주문 줄은 한 배송 단위, 수량은 옵션별 합으로 비교하고 출고·등록된 단위도 비교한다', () => {
    const shipped = { dispatchedAt: PAID, status: 'DELIVERING' }
    const r = plan(
      [line('p1', '100', shipped), line('p2', '100', shipped)],
      [manual('m1', '100', { parts: [{ optionId: 'A', quantity: 2 }] })]
    )
    expect(r.units).toEqual([
      expect.objectContaining({
        unitKey: 'WD-N-100',
        status: 'registered_manual',
        compare: 'agree',
      }),
    ])
  })

  it('등록이 없으면 ready·dispatched 모두 직접 등록 없음', () => {
    const r = plan([line('p1', '1'), line('p2', '2', { trackingNumber: 't' })])
    expect(r.units.map((u) => [u.status, u.compare])).toEqual([
      ['ready', 'missing_manual'],
      ['dispatched', 'missing_manual'],
    ])
    expect(r.summary).toMatchObject({ total: 2, ready: 1, missing_manual: 2 })
  })

  it('N배송 혼합 주문은 판매자배송 줄만 비교, N배송만 있으면 제외', () => {
    const nb = { deliveryKind: 'ARRIVAL_GUARANTEE', parts: [{ optionId: 'Z', quantity: 1 }] }
    const r = plan([line('p1', '1'), line('p2', '1', nb), line('p3', '2', nb)], [manual('m1', '1')])
    expect(r.summary).toMatchObject({ total: 1, agree: 1, holds: { arrival_guarantee: 1 } })
  })

  it('취소·클레임·미매칭은 보류만, 일부 취소 줄은 나머지와 섞여도 빠진다', () => {
    const r = plan([
      line('p1', '1', { claimStatus: 'CANCEL_DONE' }),
      line('p2', '2', { claimStatus: 'RETURN_REQUEST' }),
      line('p3', '3', { parts: null }),
      line('p4', '4', { claimStatus: 'PARTIAL_CANCEL' }),
      line('p5', '5'),
      line('p6', '5', { status: 'CANCELED' }),
    ])
    expect(r.summary.holds).toEqual({ cancelled: 1, claim: 2, unmatched_product: 1 })
    expect(r.summary).toMatchObject({ ready: 1, missing_manual: 1 })
  })

  it('수량 교차(A2·B1 vs A1·B2)는 다름', () => {
    const r = plan(
      [line('p1', '1', { parts: parts(2, 1) })],
      [manual('m1', '1', { parts: parts(1, 2) })]
    )
    expect(r.summary).toMatchObject({ mismatch: 1, agree: 0 })
    expect(r.summary.samples).toEqual([
      { unitKey: 'WD-N-1', orderRef: '1', reason: '상품·수량이 다름' },
    ])
  })

  it('주문번호 없음·채널 없음 등록은 비교 불가', () => {
    const r = plan(
      [line('p1', '1'), line('p2', '2', { parts: [{ optionId: 'B', quantity: 1 }] })],
      [
        manual('m1', null),
        manual('m2', '2', { channelLinked: false, parts: [{ optionId: 'B', quantity: 1 }] }),
      ]
    )
    expect(r.summary).toMatchObject({ unverified: 2, missing_manual: 0 })
  })

  it('주문번호 없는 등록은 수량까지 같아야 비교 불가, 보류 단위는 세지 않는다', () => {
    const r = plan(
      [line('p1', '1'), line('p2', '2', { claimStatus: 'RETURN_REQUEST' })],
      [manual('m1', null, { parts: [{ optionId: 'A', quantity: 3 }] }), manual('m2', null)]
    )
    expect(r.units.map((u) => u.compare)).toEqual(['unverified', null])
    const other = plan(
      [line('p1', '1')],
      [manual('m1', null, { parts: [{ optionId: 'A', quantity: 3 }] })]
    )
    expect(other.summary).toMatchObject({ missing_manual: 1, unverified: 0 })
  })

  it('등록 뒤 일부 취소는 사유를 따로 남긴다', () => {
    const r = plan(
      [
        line('p1', '1'),
        line('p2', '1', { status: 'CANCELED', parts: [{ optionId: 'B', quantity: 1 }] }),
      ],
      [manual('m1', '1', { parts: parts(1, 1) })]
    )
    expect(r.summary.samples[0].reason).toBe('일부 취소된 주문 — 등록 내용과 다름')
  })

  it('판정 안 하는 단위에 걸린 등록은 비교 불가로 새지 않고, 1영업일 전 주문은 빠진다', () => {
    const r = plan(
      [line('p1', '1', { paidAt: new Date('2027-01-07T01:00:00.000Z') }), line('p2', '2')],
      [manual('m1', '1')]
    )
    expect(r.units.map((u) => u.unitKey)).toEqual(['WD-N-2'])
    expect(r.summary).toMatchObject({ unverified: 0, missing_manual: 1 })
  })

  it('금요일 결제는 월요일 전에는 판정하지 않고, 7일보다 오래된 주문은 빠진다', () => {
    const old = line('p0', '0', { paidAt: new Date('2026-12-30T01:00:00.000Z') })
    const fri = line('p1', '1', { paidAt: new Date('2027-01-08T01:00:00.000Z') })
    const sat = planFulfillment({
      adapter: 'naver',
      rule: { field: 'externalOrderId' },
      lines: [old, fri],
      manual: [],
      now: new Date('2027-01-09T05:00:00.000Z'),
    })
    expect(sat.units).toEqual([])
  })

  it('쿠팡은 박스별 단위 — 같은 주문번호 등록을 박스마다 하나씩 가져간다', () => {
    const lines = [
      line('B1:v', 'O1'),
      line('B2:v', 'O1', { parts: [{ optionId: 'B', quantity: 1 }] }),
    ]
    const m1 = manual('m1', 'O1')
    const m2 = manual('m2', 'O1', { parts: [{ optionId: 'B', quantity: 1 }] })
    const both = plan(lines, [m2, m1], 'coupang')
    expect(both.units.map((u) => [u.unitKey, u.compare])).toEqual([
      ['WD-C-B1', 'agree'],
      ['WD-C-B2', 'agree'],
    ])
    expect(plan(lines, [m1], 'coupang').summary).toMatchObject({ agree: 1, missing_manual: 1 })
  })

  it('쿠팡 박스 여럿을 주문번호 한 건으로 합쳐 등록하면 묶음 등록, 합이 다르면 다름', () => {
    const lines = [
      line('B1:v', 'O1'),
      line('B2:v', 'O1', { parts: [{ optionId: 'B', quantity: 1 }] }),
    ]
    const ok = plan(lines, [manual('m1', 'O1', { parts: parts(1, 1) })], 'coupang')
    expect(ok.summary).toMatchObject({ merged_manual: 2, mismatch: 0, agree: 0 })
    expect(ok.units.map((u) => u.status)).toEqual(['registered_manual', 'registered_manual'])
    const no = plan(lines, [manual('m1', 'O1', { parts: parts(2, 1) })], 'coupang')
    expect(no.summary).toMatchObject({ merged_manual: 0, mismatch: 2 })
  })

  it('카페24 추적키와 규칙 없음', () => {
    const r = planFulfillment({
      adapter: 'cafe24',
      rule: null,
      lines: [line('i1', '20270105-1')],
      manual: [],
      now: NOW,
    })
    expect(r.units[0]).toMatchObject({ unitKey: 'WD-S-20270105-1', compare: 'unverified' })
  })
})

describe('loadFulfillPreview', () => {
  it('별칭 없는 판매채널 상품 등록에 삭제 옵션이 있으면 비교 불가', async () => {
    jest.mocked(prisma.channelOrderLine.findMany).mockResolvedValueOnce([
      {
        externalLineKey: 'p1',
        externalOrderId: '1',
        productName: '세트',
        optionText: null,
        quantity: 1,
        channelStatus: 'PAYED',
        claimStatus: null,
        paidAt: PAID,
        trackingNumber: null,
        dispatchedAt: null,
        deliveryKind: 'NORMAL',
      },
    ] as never)
    jest
      .mocked(prisma.channelProductAlias.findMany)
      .mockResolvedValueOnce([
        { aliasName: normalizeAlias('세트'), optionId: 'A', listingId: null, fulfillments: [] },
      ] as never)
    jest.mocked(prisma.invProductOption.findMany).mockResolvedValueOnce([{ id: 'A' }] as never)
    jest.mocked(prisma.delOrder.findMany).mockResolvedValueOnce([
      {
        id: 'm1',
        orderNumber: '1',
        orderDate: PAID,
        channelId: 'ch1',
        items: [
          {
            quantity: 1,
            optionId: null,
            fulfillments: [],
            listing: {
              items: [{ optionId: 'A', quantity: 1, option: { deletedAt: new Date() } }],
            },
          },
        ],
      },
    ] as never)
    const r = await loadFulfillPreview(
      {
        spaceId: 's1',
        channelId: 'ch1',
        adapter: 'naver',
        matchKeyRule: { field: 'externalOrderId' },
      } as never,
      NOW
    )
    expect(r).toMatchObject({ unverified: 1, agree: 0 })
    jest.mocked(prisma.delOrder.findMany).mockClear()
  })

  it('다중 옵션 별칭 × 수량 2 와 등록 품목의 fulfillments 가 일치한다', async () => {
    const paidAt = PAID
    jest.mocked(prisma.channelOrderLine.findMany).mockResolvedValueOnce([
      {
        externalLineKey: 'p1',
        externalOrderId: '1',
        productName: '세트',
        optionText: null,
        quantity: 2,
        channelStatus: 'PAYED',
        claimStatus: null,
        paidAt,
        trackingNumber: null,
        dispatchedAt: null,
        deliveryKind: 'NORMAL',
      },
    ] as never)
    jest.mocked(prisma.channelProductAlias.findMany).mockResolvedValueOnce([
      {
        aliasName: normalizeAlias('세트'),
        optionId: null,
        listingId: null,
        fulfillments: [
          { optionId: 'A', quantity: 1 },
          { optionId: 'B', quantity: 2 },
        ],
      },
    ] as never)
    jest
      .mocked(prisma.invProductOption.findMany)
      .mockResolvedValueOnce([{ id: 'A' }, { id: 'B' }] as never)
    jest.mocked(prisma.delOrder.findMany).mockResolvedValueOnce([
      {
        id: 'm1',
        orderNumber: '1',
        orderDate: paidAt,
        channelId: 'ch1',
        items: [{ quantity: 2, optionId: null, listing: null, fulfillments: parts(2, 4) }],
      },
    ] as never)
    const r = await loadFulfillPreview(
      {
        spaceId: 's1',
        channelId: 'ch1',
        adapter: 'naver',
        matchKeyRule: { field: 'externalOrderId' },
      } as never,
      NOW
    )
    expect(r).toMatchObject({ total: 1, agree: 1, mismatch: 0 })
    jest.mocked(prisma.delOrder.findMany).mockClear()
  })

  it('주문번호 없는 등록도 읽고 수동·일반 주문만 이 채널 또는 채널 미지정으로 읽는다', async () => {
    await loadFulfillPreview(
      { spaceId: 's1', channelId: 'ch1', adapter: 'naver', matchKeyRule: null } as never,
      NOW
    )
    const where = jest.mocked(prisma.delOrder.findMany).mock.calls[0][0]!.where!
    expect(where).toMatchObject({
      spaceId: 's1',
      orderType: 'NORMAL',
      batch: { source: 'MANUAL' },
      OR: [{ channelId: 'ch1' }, { channelId: null }],
    })
    expect(JSON.stringify(where)).not.toContain('orderNumber')
  })
})
