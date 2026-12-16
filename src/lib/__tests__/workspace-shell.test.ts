jest.mock('@/lib/prisma', () => ({ prisma: { deckInstance: { findMany: jest.fn() } } }))
jest.mock('@/lib/spaces/current-space', () => ({ resolveCurrentMembership: jest.fn() }))

import { prisma } from '@/lib/prisma'
import { listActiveDecks } from '@/lib/workspace-shell'

it('전역 비활성 deck(구 공고 제작·지원자 관리)은 사용 중 업무에서 뺀다', async () => {
  const findMany = prisma.deckInstance.findMany as jest.Mock
  findMany.mockResolvedValue([{ deckApp: { id: 'recruiting', name: '모집 관리' } }])
  await expect(listActiveDecks('s1')).resolves.toEqual([{ id: 'recruiting', name: '모집 관리' }])
  expect(findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { spaceId: 's1', isActive: true, deckApp: { isActive: true } },
    })
  )
})
