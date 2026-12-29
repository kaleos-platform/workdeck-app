/** @jest-environment node */
jest.mock('@/lib/prisma', () => ({
  prisma: { invReorderConfig: { findFirst: jest.fn() } },
}))
jest.mock('@/lib/mcp/context', () => ({ requireDeck: jest.fn().mockResolvedValue(undefined) }))
jest.mock('@/lib/inv/reorder-engine/run-plan-request', () => ({ runReorderPlanRequest: jest.fn() }))
import { prisma } from '@/lib/prisma'
import { runReorderPlanRequest } from '@/lib/inv/reorder-engine/run-plan-request'
import { sellerHubTools } from '../seller-hub-tools'
import type { McpToolContext } from '../types'

const tool = sellerHubTools.find((t) => t.name === 'sellerhub_get_reorder_preview')!
const ctx = { spaceId: 'sp1' } as McpToolContext

it('발주 예측 제외 상품은 오류 대신 제외 결과를 돌려준다', async () => {
  ;(prisma.invReorderConfig.findFirst as jest.Mock).mockResolvedValue({ excludeFromForecast: true })
  const out = (await tool.execute(ctx, { productId: 'p1' })) as Record<string, unknown>
  expect(out).toMatchObject({ productId: 'p1', excludedFromForecast: true, totalOrderQty: 0 })
  expect(runReorderPlanRequest).not.toHaveBeenCalled()
  expect(prisma.invReorderConfig.findFirst).toHaveBeenCalledWith(
    expect.objectContaining({ where: { productId: 'p1', product: { spaceId: 'sp1' } } })
  )
})
