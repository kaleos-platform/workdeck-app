/** @jest-environment node */
import { buildAnalysisContext } from '../data-builder'

const mockQueryRaw = jest.fn()
const mockTargets = jest.fn()

jest.mock('@/lib/prisma', () => ({
  prisma: {
    $queryRaw: (...args: unknown[]) => mockQueryRaw(...args),
    keywordStatus: { findMany: async () => [] },
    productStatus: { findMany: async () => [] },
    campaignTarget: { findMany: () => mockTargets() },
    dailyMemo: { findMany: async () => [] },
    campaignMeta: { findMany: async () => [] },
    analysisRule: { findMany: async () => [] },
  },
}))

const campaignRow = (over: Record<string, unknown> = {}) => ({
  campaignId: 'c1',
  campaignName: '새 이름',
  adCost: 10000,
  impressions: 5000,
  clicks: 100,
  orders: 2,
  revenue: 8000, // ROAS 80%
  ...over,
})

function run(rows: unknown[], targets: unknown[] = []) {
  mockQueryRaw.mockReset()
  mockQueryRaw.mockResolvedValueOnce(rows).mockResolvedValueOnce([])
  mockTargets.mockResolvedValue(targets)
  return buildAnalysisContext('ws', new Date('2026-11-01'), new Date('2026-11-30'))
}

const target = (targetRoas: number | null) => ({
  campaignId: 'c1',
  dailyBudget: null,
  targetRoas,
  effectiveDate: new Date('2026-11-01'),
})

test('집계는 campaignId 로만 묶고 이름은 최신 이름을 고른다(이름 변경 캠페인이 갈라지지 않음)', async () => {
  await run([campaignRow()])
  const [campaignSql, keywordSql] = mockQueryRaw.mock.calls.map((c) => (c[0] as string[]).join('?'))
  expect(campaignSql).toMatch(/GROUP BY "campaignId"\s+ORDER/)
  expect(keywordSql).toMatch(/GROUP BY "campaignId", "keyword"\s+ORDER/)
  expect(campaignSql).toMatch(/ORDER BY "date" DESC/)
})

test('이름이 바뀐 캠페인도 판정 신호는 1개', async () => {
  const ctx = await run([campaignRow()], [target(100)])
  expect(ctx.campaigns).toHaveLength(1)
  expect(ctx.deterministicSignals.filter((s) => s.campaignId === 'c1')).toHaveLength(1)
})

describe('목표 ROAS 미설정 캠페인', () => {
  test('ROAS 100% 미만이면 ADJUST_BUDGET·MEDIUM 신호', async () => {
    const ctx = await run([campaignRow()])
    expect(ctx.deterministicSignals).toEqual([
      expect.objectContaining({
        type: 'ADJUST_BUDGET',
        priority: 'MEDIUM',
        campaignId: 'c1',
        currentValue: 80,
        appliedRule: '목표 미설정·30일 ROAS 100% 미만(손익분기 이하)',
      }),
    ])
  })

  test('targetRoas 가 null 이어도 미설정으로 본다', async () => {
    const ctx = await run([campaignRow()], [target(null)])
    expect(ctx.deterministicSignals).toHaveLength(1)
  })

  test('ROAS 100% 이상이면 신호 없음', async () => {
    const ctx = await run([campaignRow({ revenue: 12000 })])
    expect(ctx.deterministicSignals).toEqual([])
  })

  test('ROAS 산출 불가(광고비 0)면 신호 없음', async () => {
    const ctx = await run([campaignRow({ adCost: 0, revenue: 0 })])
    expect(ctx.deterministicSignals).toEqual([])
  })
})

test('목표가 있으면 기존 목표 ROAS 규칙만 적용(100% 미만 신호 중복 없음)', async () => {
  const ctx = await run([campaignRow()], [target(200)])
  expect(ctx.deterministicSignals).toEqual([
    expect.objectContaining({ type: 'PAUSE_CAMPAIGN', appliedRule: '목표 ROAS' }),
  ])
})
