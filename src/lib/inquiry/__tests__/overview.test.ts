/** @jest-environment node */
import { fillDaily, getInquiryOverview, last30Since } from '../overview'

jest.mock('server-only', () => ({}))
const raws: { sql: string; values: unknown[] }[] = []
const rawResults: unknown[][] = []
const p = {
  $queryRaw: jest.fn(async (q: { sql: string; values: unknown[] }) => {
    raws.push({ sql: q.sql, values: q.values })
    const sql = q.sql
    if (sql.includes('percentile_cont')) return rawResults[1] ?? [{ n: 0, ms: null }]
    return rawResults[0] ?? []
  }),
  inquiryConversation: {
    groupBy: jest.fn(async (a: { by: string[] }) =>
      a.by[0] === 'status'
        ? [
            { status: 'NEEDS_REPLY', _count: { _all: 3 } },
            { status: 'DRAFT_READY', _count: { _all: 1 } },
            { status: 'SPAM_SUSPECTED', _count: { _all: 2 } },
          ]
        : [{ category: 'quote', _count: { _all: 4 } }]
    ),
    count: jest.fn(async () => 5),
    findFirst: jest.fn(async () => ({ id: 'x' })),
    findMany: jest.fn(async () => [
      {
        id: 'c1',
        status: 'NEEDS_REPLY',
        summary: 's',
        createdAt: new Date('2026-12-01T00:00:00Z'),
        contactNameEnc: 'ENC',
        contactNameIv: 'IV',
        contactEmailEnc: 'E',
      },
    ]),
  },
}
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return p
  },
}))
jest.mock('@/lib/inquiry/pii', () => ({ decryptInquiryContact: () => ({ name: '홍' }) }))
jest.mock('@/lib/inquiry/categories', () => ({
  getInquirySettings: async () => ({ categories: [{ key: 'quote', label: '견적', active: true }] }),
}))
const gaps = jest.fn<Promise<number>, unknown[]>(async () => 7)
jest.mock('@/lib/inquiry/knowledge-gaps', () => ({
  countKnowledgeGaps: (...a: unknown[]) => gaps(...a),
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type W = { where: Record<string, any> }
const now = new Date('2026-12-18T15:30:00Z')
beforeEach(() => {
  jest.clearAllMocks()
  raws.length = 0
  rawResults.length = 0
})

test('last30Since = KST 오늘 0시 - 29일', () => {
  expect(last30Since(now).toISOString()).toBe('2026-11-19T15:00:00.000Z')
})

test('fillDaily 30칸, 마지막=KST 오늘', () => {
  const d = fillDaily(
    [
      { day: '2026-11-20', n: 1 },
      { day: '2026-12-19', n: 2 },
    ],
    now
  )
  expect(d).toHaveLength(30)
  expect(d[0]).toEqual({ date: '2026-11-20', received: 1 })
  expect(d.at(-1)).toEqual({ date: '2026-12-19', received: 2 })
  expect(d.filter((x) => x.received === 0)).toHaveLength(28)
})

test('집계 where: today·over24h·롤링 30일', async () => {
  const o = await getInquiryOverview('s1', null, now, { includeKnowledgeGaps: false })
  const wheres = p.inquiryConversation.count.mock.calls.map((c) => (c as unknown as W[])[0])
  expect(
    wheres.some((w) => w.where.createdAt?.gte?.toISOString() === '2026-12-18T15:00:00.000Z')
  ).toBe(true)
  const over = wheres.find((w) => w.where.createdAt?.lte)!
  expect(over.where.status).toEqual({ in: ['NEEDS_REPLY', 'DRAFT_READY', 'ON_HOLD'] })
  expect(over.where.createdAt.lte.toISOString()).toBe('2026-12-17T15:30:00.000Z')
  expect(
    wheres.some((w) => w.where.createdAt?.gte?.toISOString() === '2026-11-18T15:30:00.000Z')
  ).toBe(true)
  expect(o.counts).toMatchObject({ needsReply: 3, draftReady: 1, onHold: 0, spam: 2, open: 4 })
  expect(o.knowledgeGaps).toBeNull()
  expect(gaps).not.toHaveBeenCalled()
})

test('중앙값 n=0 → null, 일별 raw 채움', async () => {
  rawResults[0] = [{ day: '2026-12-19', n: 2 }]
  rawResults[1] = [{ n: 0, ms: null }]
  const o = await getInquiryOverview('s1', null, now, { includeKnowledgeGaps: false })
  expect(o.last30.replied).toBe(0)
  expect(o.last30.medianFirstReplyMs).toBeNull()
  expect(o.last30.daily.at(-1)!.received).toBe(2)
})

test('중앙값 값 전달', async () => {
  rawResults[1] = [{ n: 3, ms: 1234.5 }]
  const o = await getInquiryOverview('s1', null, now, { includeKnowledgeGaps: false })
  expect(o.last30).toMatchObject({ replied: 3, medianFirstReplyMs: 1235 })
})

test('brandId: 모든 where·raw 에 포함, hasAny 제외', async () => {
  await getInquiryOverview('s1', 'b1', now, { includeKnowledgeGaps: true })
  const calls = [
    ...p.inquiryConversation.groupBy.mock.calls,
    ...p.inquiryConversation.count.mock.calls,
    ...p.inquiryConversation.findMany.mock.calls,
  ] as unknown[][]
  for (const c of calls) expect((c[0] as W).where.brandId).toBe('b1')
  const hasAny = (p.inquiryConversation.findFirst.mock.calls[0] as unknown[])[0] as W
  expect(hasAny.where).toEqual({ spaceId: 's1' })
  for (const r of raws) expect(r.values).toContain('b1')
  expect(gaps).toHaveBeenCalledWith('s1', {
    since: new Date('2026-11-18T15:30:00Z'),
    brandId: 'b1',
  })
})

test('includeKnowledgeGaps true → 숫자, oldest 연락처 암호문 없음', async () => {
  const o = await getInquiryOverview('s1', null, now, { includeKnowledgeGaps: true })
  expect(o.knowledgeGaps).toBe(7)
  expect(o.oldest[0]).toEqual({
    id: 'c1',
    status: 'NEEDS_REPLY',
    summary: 's',
    name: '홍',
    createdAt: '2026-12-01T00:00:00.000Z',
  })
  expect(o.topCategories).toEqual([{ key: 'quote', label: '견적', count: 4 }])
})

test('oldest: 요약이 없으면 첫 문의 본문 앞 80자를 보인다', async () => {
  p.inquiryConversation.findMany.mockResolvedValueOnce([
    {
      id: 'c2',
      status: 'NEEDS_REPLY',
      summary: null,
      createdAt: new Date('2026-12-01T00:00:00Z'),
      contactNameEnc: 'ENC',
      contactNameIv: 'IV',
      messages: [{ bodyText: '가'.repeat(100) }],
    },
  ] as never)
  const o = await getInquiryOverview('s1', null, now, { includeKnowledgeGaps: false })
  expect(o.oldest[0].summary).toBe('가'.repeat(80))
})
