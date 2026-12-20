/** @jest-environment node */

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
    json: async () => ({ message }),
  }),
}))

jest.mock('@/lib/prisma', () => ({
  prisma: {
    delOrder: { findUnique: jest.fn(), update: jest.fn() },
    invMovement: { count: jest.fn() },
    invStorageLocation: { findFirst: jest.fn() },
    invProductOption: { findFirst: jest.fn() },
    channel: { findFirst: jest.fn() },
  },
}))

jest.mock('@/lib/del/encryption', () => ({ encryptOrderPii: jest.fn() }))

import { prisma } from '@/lib/prisma'
import { resolveDeckContext } from '@/lib/api-helpers'
import { PATCH } from '../route'

const findUnique = prisma.delOrder.findUnique as jest.Mock
const update = prisma.delOrder.update as jest.Mock
const movementCount = prisma.invMovement.count as jest.Mock

type Res = { status: number; json: () => Promise<{ message: string }> }
const call = async (body: unknown) =>
  (await PATCH({ json: async () => body } as never, {
    params: Promise.resolve({ orderId: 'o1' }),
  })) as unknown as Res

const order = (over: Record<string, unknown>) => ({
  id: 'o1',
  spaceId: 'space-1',
  batchId: 'b1',
  orderType: 'EXCHANGE',
  batch: { status: 'COMPLETED', source: 'MANUAL' },
  ...over,
})

beforeEach(() => {
  jest.resetAllMocks()
  ;(resolveDeckContext as jest.Mock).mockResolvedValue({ space: { id: 'space-1' } })
})

it('완료 묶음 EXCHANGE→NORMAL: RETURN 기록 있으면 400', async () => {
  findUnique.mockResolvedValue(order({}))
  movementCount.mockResolvedValue(1)
  const res = await call({ orderType: 'NORMAL' })
  expect(res.status).toBe(400)
  expect((await res.json()).message).toContain('회수 입고 기록이 있어')
  expect(movementCount).toHaveBeenCalledWith({
    where: { spaceId: 'space-1', delBatchId: 'b1', type: 'RETURN', referenceId: 'delOrder:o1' },
  })
  expect(update).not.toHaveBeenCalled()
})

it('완료 묶음 EXCHANGE→NORMAL: RETURN 없으면 허용', async () => {
  findUnique.mockResolvedValue(order({}))
  movementCount.mockResolvedValue(0)
  const res = await call({ orderType: 'NORMAL' })
  expect(res.status).toBe(200)
  expect(update).toHaveBeenCalledWith({
    where: { id: 'o1' },
    data: expect.objectContaining({ orderType: 'NORMAL', originalOrderNumber: null }),
  })
})

it('미완료 묶음 EXCHANGE→NORMAL: 재고 조회 없이 허용', async () => {
  findUnique.mockResolvedValue(order({ batch: { status: 'DRAFT', source: 'MANUAL' } }))
  const res = await call({ orderType: 'NORMAL' })
  expect(res.status).toBe(200)
  expect(movementCount).not.toHaveBeenCalled()
})

it('완료 묶음 NORMAL→EXCHANGE: 허용', async () => {
  findUnique.mockResolvedValue(order({ orderType: 'NORMAL' }))
  const res = await call({ orderType: 'EXCHANGE', originalOrderNumber: '2026120658753281' })
  expect(res.status).toBe(200)
  expect(update).toHaveBeenCalledWith({
    where: { id: 'o1' },
    data: expect.objectContaining({
      orderType: 'EXCHANGE',
      originalOrderNumber: '2026120658753281',
    }),
  })
})

it('완료 묶음에서 회수 위치·상품 변경은 400', async () => {
  findUnique.mockResolvedValue(order({}))
  expect((await call({ returnLocationId: 'l1' })).status).toBe(400)
  expect((await call({ returnOptionId: 'op1' })).status).toBe(400)
  expect(update).not.toHaveBeenCalled()
})

it('잘못된 orderType 은 400', async () => {
  findUnique.mockResolvedValue(order({ batch: { status: 'DRAFT', source: 'MANUAL' } }))
  expect((await call({ orderType: 'X' })).status).toBe(400)
})
