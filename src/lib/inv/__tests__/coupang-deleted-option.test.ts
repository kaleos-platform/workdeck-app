import { prisma } from '@/lib/prisma'
import { loadRocketDailyOptionQty, upsertOutboundMovement } from '../coupang-sales-to-movement'

jest.mock('@/lib/prisma', () => ({
  prisma: {
    $transaction: jest.fn(),
    inventoryRecord: { findMany: jest.fn() },
    invLocationProductMap: { findMany: jest.fn() },
    invProductOption: { findMany: jest.fn() },
  },
}))
jest.mock('@/lib/inv/resolve-coupang-workspace', () => ({
  resolveCoupangWorkspaceForSpace: jest.fn().mockResolvedValue({
    workspaceId: 'w',
    locationId: 'l',
  }),
  resolveCoupangWorkspaceForSpaceStrict: jest.fn(),
}))

const db = prisma as unknown as Record<string, Record<string, jest.Mock>> & {
  $transaction: jest.Mock
}

it('삭제된 옵션으로는 OUTBOUND 를 만들지 않는다(skipped)', async () => {
  const tx = {
    $executeRaw: jest.fn(),
    invProductOption: { findFirst: jest.fn().mockResolvedValue(null) },
    invMovement: { findFirst: jest.fn() },
  }
  db.$transaction.mockImplementation((cb: (t: typeof tx) => unknown) => cb(tx))
  expect(
    await upsertOutboundMovement({
      spaceId: 's',
      optionId: 'gone',
      locationId: 'l',
      channelId: 'c',
      quantity: 3,
      movementDate: new Date(),
      referenceId: 'ref',
    })
  ).toBe('skipped')
  expect(tx.invProductOption.findFirst.mock.calls[0][0].where).toEqual(
    expect.objectContaining({ deletedAt: null })
  )
  expect(tx.invMovement.findFirst).not.toHaveBeenCalled()
})

it('삭제된 옵션이 섞인 로켓 매핑은 미매핑으로 집계한다', async () => {
  const day = new Date('2026-12-01T00:00:00+09:00')
  db.inventoryRecord.findMany.mockImplementation(async (args: { where: { fileType: string } }) =>
    args.where.fileType === 'VENDOR_ITEM_METRICS'
      ? [
          {
            snapshotDate: day,
            productId: 'p',
            optionId: null,
            skuId: 'SKU-OK',
            salesQty30d: 2,
            revenue30d: 200,
          },
          {
            snapshotDate: day,
            productId: 'p',
            optionId: null,
            skuId: 'SKU-GONE',
            salesQty30d: 3,
            revenue30d: 300,
          },
        ]
      : []
  )
  db.invLocationProductMap.findMany.mockResolvedValue([
    { externalCode: 'SKU-OK', items: [{ optionId: 'ok', quantity: 1 }] },
    {
      externalCode: 'SKU-GONE',
      items: [
        { optionId: 'ok', quantity: 1 },
        { optionId: 'gone', quantity: 1 },
      ],
    },
  ])
  db.invProductOption.findMany.mockResolvedValue([
    {
      id: 'ok',
      name: 'A',
      productId: 'p',
      deletedAt: null,
      product: { name: 'P', internalName: null },
    },
    {
      id: 'gone',
      name: 'B',
      productId: 'p',
      deletedAt: new Date(),
      product: { name: 'P', internalName: null },
    },
  ])

  const res = await loadRocketDailyOptionQty('s', day, day)
  expect(res.unmapped).toEqual({ quantity: 3, revenue: 300 })
  expect(res.rows).toHaveLength(1)
  expect(res.rows[0]).toEqual(
    expect.objectContaining({ optionId: 'ok', quantity: 2, revenue: 200 })
  )
})
