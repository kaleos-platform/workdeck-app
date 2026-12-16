/**
 * 제안의 변경 전 상태(snapshot)와 기준 버전(baseVersion)이 같은 스냅숏에서 읽히는지 — 실 DB e2e.
 * 두 읽기 사이에 다른 연결이 대상을 바꿔도(A→B, 되돌려 A→B→A 포함) 둘이 갈라지지 않아야 한다.
 */
import { prisma } from '@/lib/prisma'
import { createPendingAction } from '../create'
import { getActionDefinition } from '../registry'

jest.mock('@/lib/billing/entitlement', () => ({ deckUnavailableReason: async () => null }))
jest.mock('@/lib/slack/notify-pending-action', () => ({ notifyPendingAction: jest.fn() }))

const RUN = Boolean(process.env.DATABASE_URL)
const d = RUN ? describe : describe.skip

const SPACE_ID = 'e2e00000-0000-4000-8000-0000000000c1'
const ACCT_ID = 'e2e00000-0000-4000-8000-0000000000c3'

d('snapshot·baseVersion 같은 스냅숏 (실 DB)', () => {
  let txnId: string
  let categoryId: string
  let otherCategoryId: string

  const cleanup = async () => {
    await prisma.agentPendingAction.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.finTransaction.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.finCategory.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.finAccount.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.deckInstance.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.space.deleteMany({ where: { id: SPACE_ID } })
  }

  beforeAll(async () => {
    await cleanup()
    await prisma.space.create({ data: { id: SPACE_ID, name: 'E2E Atomic', type: 'PERSONAL' } })
    await prisma.deckApp.upsert({
      where: { id: 'finance' },
      update: {},
      create: { id: 'finance', name: 'finance' },
    })
    await prisma.deckInstance.create({
      data: { spaceId: SPACE_ID, deckAppId: 'finance', isActive: true },
    })
    await prisma.finAccount.create({
      data: { id: ACCT_ID, spaceId: SPACE_ID, name: 'E2E 계좌', kind: 'BANK', institution: '은행' },
    })
    categoryId = (
      await prisma.finCategory.create({
        data: { spaceId: SPACE_ID, name: '식비', type: 'EXPENSE' },
      })
    ).id
    otherCategoryId = (
      await prisma.finCategory.create({
        data: { spaceId: SPACE_ID, name: '교통', type: 'EXPENSE' },
      })
    ).id
    txnId = (
      await prisma.finTransaction.create({
        data: {
          spaceId: SPACE_ID,
          accountId: ACCT_ID,
          txnDate: new Date('2026-06-01T00:00:00'),
          direction: 'OUT',
          amount: 12000,
          classStatus: 'UNCLASSIFIED',
          description: '스타벅스',
          counterparty: '스타벅스코리아',
          identityKey: `e2e-atomic-${Date.now()}`,
          contentHash: 'h',
        },
      })
    ).id
  })
  afterAll(async () => {
    await cleanup()
    await prisma.$disconnect()
  })

  test('기준 버전을 읽은 뒤 다른 연결이 대상을 바꿔도 snapshot 은 같은 상태를 본다', async () => {
    const def = getActionDefinition('finance.transaction.reclassify')!
    const origSnapshot = def.snapshot!
    const spy = jest.spyOn(def, 'snapshot').mockImplementation(async (ctx, params, db) => {
      // 기준 버전 읽기와 snapshot 읽기 사이에 별도 연결이 커밋으로 대상을 바꾼다.
      await prisma.finTransaction.update({
        where: { id: txnId },
        data: { categoryId: otherCategoryId, classStatus: 'CLASSIFIED' },
      })
      return origSnapshot(ctx, params, db)
    })
    try {
      const res = await createPendingAction({
        spaceId: SPACE_ID,
        actionType: 'finance.transaction.reclassify',
        params: { transactionId: txnId, categoryId, learn: false },
        summary: 's',
        source: 'MCP',
        actor: { type: 'agent', id: 'ag-e2e' },
        skipNotify: true,
      })
      const row = await prisma.agentPendingAction.findUniqueOrThrow({ where: { id: res.actionId } })
      expect(spy).toHaveBeenCalledTimes(1)
      expect(row.beforeState).toEqual({ categoryId: null, classStatus: 'UNCLASSIFIED' })
      expect(JSON.parse(row.baseVersion as string)).toMatchObject({
        categoryId: null,
        classStatus: 'UNCLASSIFIED',
      })
      // 변경은 실제로 커밋됐다 — 읽기가 격리됐을 뿐이다.
      const now = await prisma.finTransaction.findUniqueOrThrow({ where: { id: txnId } })
      expect(now.categoryId).toBe(otherCategoryId)
    } finally {
      spy.mockRestore()
    }
  })
})
