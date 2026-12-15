/** @jest-environment node */
import { buildAnalysisContext } from '../data-builder'

const mockQueryRaw = jest.fn()
const mockTargets = jest.fn()
const mockCandidates = jest.fn()

jest.mock('@/lib/coupang-ads/negative-keyword-candidates', () => ({
  getNegativeKeywordCandidates: (...args: unknown[]) => mockCandidates(...args),
}))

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
  mockCandidates.mockReset()
  mockCandidates.mockResolvedValue({ campaigns: [] })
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
  const groupBy = (sql: string) => sql.match(/GROUP BY[^\n]*/)![0]
  expect(groupBy(campaignSql)).toBe('GROUP BY "campaignId"')
  expect(groupBy(keywordSql)).toBe('GROUP BY "campaignId", "keyword"')
  expect(groupBy(campaignSql)).not.toContain('campaignName')
  expect(groupBy(keywordSql)).not.toContain('campaignName')
  expect(campaignSql).toMatch(/ORDER BY "date" DESC, "id" DESC/)
  expect(keywordSql).toMatch(/ORDER BY "date" DESC, "id" DESC/)
})

test('최신 목표 행의 targetRoas 가 null 이어도 가장 최근의 non-null 목표를 쓴다', async () => {
  const ctx = await run(
    [campaignRow()],
    [target(null), { ...target(300), effectiveDate: new Date('2026-10-01') }]
  )
  expect(ctx.deterministicSignals).toEqual([
    expect.objectContaining({
      type: 'PAUSE_CAMPAIGN',
      thresholdValue: 300,
      appliedRule: '목표 ROAS',
    }),
  ])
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

describe('REMOVE_KEYWORD 신호 = 제외 키워드 후보', () => {
  const candidate = (keyword: string) => ({
    keyword,
    adCost30: 25000,
    clicks30: 40,
    orders30: 0,
    lastSpendDate: '2026-11-29',
  })
  const kwRow = {
    campaignId: 'c1',
    campaignName: '새 이름',
    keyword: '비효율어',
    adCost: 500,
    impressions: 9000,
    clicks: 50,
    orders: 0,
  }

  test('후보를 그대로 신호로 만들고, 후보에 없는 키워드(보호·제거·보류)는 내지 않는다', async () => {
    mockQueryRaw.mockReset()
    mockQueryRaw
      .mockResolvedValueOnce([campaignRow({ revenue: 12000 })])
      .mockResolvedValueOnce([kwRow])
    mockTargets.mockResolvedValue([])
    mockCandidates.mockReset()
    mockCandidates.mockResolvedValue({
      campaigns: [
        {
          campaignId: 'c1',
          campaignName: '캠페인1',
          candidates: [candidate('후보어')],
          protected: [],
        },
      ],
    })
    const ctx = await buildAnalysisContext('ws', new Date('2026-11-01'), new Date('2026-11-30'))
    expect(ctx.deterministicSignals).toEqual([
      expect.objectContaining({
        type: 'REMOVE_KEYWORD',
        priority: 'HIGH',
        campaignId: 'c1',
        campaignName: '캠페인1',
        target: '후보어',
        metric: 'negative_keyword_candidate',
        currentValue: 25000,
        thresholdValue: null,
        appliedRule: '제외 키워드 후보(30일 광고비≥10,000원·클릭≥10·14일 주문 0·90일 주문 보호)',
        reason: '30일 광고비 25,000원·클릭 40회, 14일 주문 0건.',
      }),
    ])
    // inefficientKeywords 는 그대로 유지
    expect(ctx.inefficientKeywords.map((k) => k.keyword)).toEqual(['비효율어'])
    expect(mockCandidates).toHaveBeenCalledWith('ws')
  })

  test('후보 조회가 실패해도 분석은 계속되고 REMOVE_KEYWORD 신호만 없다', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    mockQueryRaw.mockReset()
    mockQueryRaw.mockResolvedValueOnce([campaignRow()]).mockResolvedValueOnce([])
    mockTargets.mockResolvedValue([])
    mockCandidates.mockReset()
    mockCandidates.mockRejectedValue(new Error('boom'))
    const ctx = await buildAnalysisContext('ws', new Date('2026-11-01'), new Date('2026-11-30'))
    expect(ctx.deterministicSignals.map((s) => s.type)).toEqual(['ADJUST_BUDGET'])
    spy.mockRestore()
  })
})
