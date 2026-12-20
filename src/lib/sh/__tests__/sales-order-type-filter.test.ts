/** 판매·발주 수요 집계가 교환 재발송(orderType EXCHANGE)을 읽지 않는지 where 단언. */
import { loadOptionDemand } from '@/lib/inv/option-demand'
import { loadProductSales } from '../product-sales'
import { prisma } from '@/lib/prisma'

jest.mock('@/lib/prisma', () => ({
  prisma: {
    delOrder: { findMany: jest.fn().mockResolvedValue([]) },
    delOrderItem: { findMany: jest.fn().mockResolvedValue([]) },
  },
}))

const ch = [{ id: 'c1', name: '채널', externalSource: null }]
const from = new Date('2026-12-01T00:00:00Z')
const to = new Date('2026-12-20T00:00:00Z')

it('발주 수요(option-demand)는 NORMAL 주문만', async () => {
  await loadOptionDemand('s1', from, to, ch)
  const arg = (prisma.delOrderItem.findMany as jest.Mock).mock.calls[0][0]
  expect(arg.where.order).toMatchObject({ spaceId: 's1', orderType: 'NORMAL' })
})

it('판매분석 상품 탭(product-sales)은 NORMAL 주문만', async () => {
  await loadProductSales('s1', from, to, ch)
  const arg = (prisma.delOrder.findMany as jest.Mock).mock.calls[0][0]
  expect(arg.where).toMatchObject({ spaceId: 's1', orderType: 'NORMAL' })
})
