/**
 * @jest-environment node
 */
import { NextRequest } from 'next/server'

const tx = {
  $executeRaw: jest.fn(),
  invStockLevel: { findMany: jest.fn() },
  invMovement: { create: jest.fn() },
  invProductOption: { update: jest.fn(), delete: jest.fn() },
  channelProductAliasFulfillment: { deleteMany: jest.fn() },
  channelProductAlias: { deleteMany: jest.fn() },
}
const none = () => ({ findFirst: jest.fn().mockResolvedValue(null) })
const mockPrisma = {
  invProduct: { findFirst: jest.fn() },
  invProductOption: { findFirst: jest.fn() },
  invStockLevel: { findMany: jest.fn() },
  productionRunItem: none(),
  pricingScenarioItem: none(),
  productListingItem: none(),
  delOrderItemFulfillment: none(),
  reorderPlanItem: none(),
  reorderPlanAccuracy: none(),
  $transaction: jest.fn(),
}
const mockLock = jest.fn()
const mockSetStock = jest.fn()

jest.mock('@/lib/api-helpers', () => ({
  resolveDeckContext: jest.fn(async () => ({ space: { id: 'space-1' } })),
  errorResponse: (message: string, status: number, extra?: Record<string, unknown>) =>
    Response.json({ message, ...extra }, { status }),
}))
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
jest.mock('@/lib/inv/movement-processor', () => ({
  lockStockLevel: (...a: unknown[]) => mockLock(...a),
  setStockLevel: (...a: unknown[]) => mockSetStock(...a),
}))

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { DELETE } = require('../route') as typeof import('../route')

const call = async (query = '') =>
  (await DELETE(new NextRequest(`http://localhost/x${query}`, { method: 'DELETE' }), {
    params: Promise.resolve({ productId: 'p-1', optionId: 'opt-1' }),
  }))!

beforeEach(() => {
  jest.clearAllMocks()
  mockPrisma.invProduct.findFirst.mockResolvedValue({ id: 'p-1' })
  mockPrisma.invProductOption.findFirst.mockResolvedValue({ id: 'opt-1' })
  mockPrisma.invStockLevel.findMany.mockResolvedValue([{ quantity: -21 }])
  mockPrisma.$transaction.mockImplementation((cb: (t: typeof tx) => unknown) => cb(tx))
  tx.invStockLevel.findMany.mockResolvedValue([{ locationId: 'office' }])
  mockSetStock.mockResolvedValue({ before: -21, after: 0 })
})

describe('DELETE option', () => {
  it('재고가 남았는데 플래그 없음 → 409 + remaining, 아무것도 바꾸지 않음', async () => {
    const res = await call()
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual(
      expect.objectContaining({ remaining: -21, stockedLocations: 1 })
    )
    expect(mockPrisma.$transaction).not.toHaveBeenCalled()
    expect(tx.invMovement.create).not.toHaveBeenCalled()
  })

  it('합계 0이지만 보관 장소별 상쇄 재고(+5/-5) → 409 + remaining 0 + stockedLocations', async () => {
    mockPrisma.invStockLevel.findMany.mockResolvedValue([{ quantity: 5 }, { quantity: -5 }])
    const res = await call()
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.remaining).toBe(0)
    expect(body.stockedLocations).toBe(2)
    expect(body.message).toContain('보관 장소별')
    expect(mockPrisma.invStockLevel.findMany).toHaveBeenCalledWith({
      where: { optionId: 'opt-1', quantity: { not: 0 } },
      select: { quantity: true },
    })
    expect(mockPrisma.$transaction).not.toHaveBeenCalled()
  })

  it('zeroStock=1 → 같은 트랜잭션에서 0으로 조정 기록 후 소프트삭제(기록 보존)', async () => {
    const res = await call('?zeroStock=1')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, softDeleted: true })
    expect(mockLock).toHaveBeenCalledWith(tx, 'opt-1', 'office')
    expect(mockSetStock).toHaveBeenCalledWith(tx, 'space-1', 'opt-1', 'office', 0)
    expect(tx.invMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        spaceId: 'space-1',
        optionId: 'opt-1',
        locationId: 'office',
        type: 'ADJUSTMENT',
        quantity: 21,
        reason: '옵션 삭제',
      }),
    })
    expect(tx.invProductOption.update).toHaveBeenCalledWith({
      where: { id: 'opt-1' },
      data: { deletedAt: expect.any(Date) },
    })
    expect(tx.invProductOption.delete).not.toHaveBeenCalled()
    // 하드 삭제였다면 지워졌을 별칭 매핑도 정리
    expect(tx.channelProductAliasFulfillment.deleteMany).toHaveBeenCalledWith({
      where: { optionId: 'opt-1' },
    })
    expect(tx.channelProductAlias.deleteMany).toHaveBeenCalledWith({ where: { optionId: 'opt-1' } })
  })

  it('재고 0 → 플래그 없이도 기존처럼 완전삭제(204)', async () => {
    mockPrisma.invStockLevel.findMany.mockResolvedValue([])
    const res = await call()
    expect(res.status).toBe(204)
    expect(tx.invMovement.create).not.toHaveBeenCalled()
    expect(tx.channelProductAliasFulfillment.deleteMany).toHaveBeenCalledWith({
      where: { optionId: 'opt-1' },
    })
    expect(tx.invProductOption.delete).toHaveBeenCalledWith({ where: { id: 'opt-1' } })
  })
})
