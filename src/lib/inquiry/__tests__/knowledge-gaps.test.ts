/** @jest-environment node */
import { countResolvedGaps, listKnowledgeGaps } from '../knowledge-gaps'

const sqls: string[] = []
const params: unknown[][] = []
const raw = jest.fn()
const findMany = jest.fn()
jest.mock('@/lib/prisma', () => ({
  prisma: {
    $queryRaw: (strings: TemplateStringsArray, ...v: unknown[]) => {
      sqls.push(strings.join('?'))
      params.push(v)
      return raw(strings, ...v)
    },
    inquiryConversation: { findMany: (...a: unknown[]) => findMany(...a) },
  },
}))

const conv = (id: string, messages: { direction: string; aiMeta: unknown }[]) => ({
  id,
  brandId: 'b1',
  category: 'quote',
  summary: '요약',
  createdAt: new Date('2026-12-01T00:00:00Z'),
  knowledgeGapAt: new Date('2026-12-02T00:00:00Z'),
  // 원문·연락처가 실수로 select 돼도 응답에 새지 않아야 한다
  bodyText: '고객 원문',
  contactEmailEnc: 'secret',
  messages,
})

beforeEach(() => {
  jest.clearAllMocks()
  sqls.length = 0
  params.length = 0
})

test('DB 조건: 미처리 + 처리 후 다시 생긴 갭 포함, 원문 파기·스팸 제외, 접수 최신순', async () => {
  raw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ n: 0 }])
  await listKnowledgeGaps('s1', 1)
  const q = sqls[0]!
  expect(q).toContain('"knowledgeGapAt" IS NOT NULL')
  expect(q).toContain('"rawPurgedAt" IS NULL')
  expect(q).toContain(`status <> 'SPAM_SUSPECTED'`)
  expect(q).toContain(
    '"knowledgeGapHandledAt" IS NULL OR "knowledgeGapHandledAt" < "knowledgeGapAt"'
  )
  expect(q).toContain('ORDER BY "createdAt" DESC, id DESC')
  expect(params[0]).toEqual(['s1', 50, 0])
})

test('오래된 갭은 페이지로 접근 — page 6 은 OFFSET 250', async () => {
  raw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ n: 251 }])
  const r = await listKnowledgeGaps('s1', 6)
  expect(params[0]).toEqual(['s1', 50, 250])
  expect(r.total).toBe(251)
})

test('최신 초안이 사람이 쓴 웹 초안이면 그 앞의 AI 초안 missingInfo 를 보인다', async () => {
  raw.mockResolvedValueOnce([{ id: 'c1' }]).mockResolvedValueOnce([{ n: 1 }])
  findMany.mockResolvedValueOnce([
    conv('c1', [
      {
        direction: 'OUTBOUND_DRAFT',
        aiMeta: { source: 'web', missingInfo: ['근거 없는 수치: 9,999원'] },
      },
      { direction: 'OUTBOUND_DRAFT', aiMeta: { source: 'ai', missingInfo: ['수량'] } },
      { direction: 'INBOUND', aiMeta: null },
    ]),
  ])
  const { gaps } = await listKnowledgeGaps('s1')
  expect(gaps[0]!.missingInfo).toEqual(['수량'])
})

test('사유·필요 정보 매핑과 응답 키(원문·연락처 없음)', async () => {
  raw
    .mockResolvedValueOnce([{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }])
    .mockResolvedValueOnce([{ n: 3 }])
  findMany.mockResolvedValueOnce([
    conv('c2', [
      { direction: 'OUTBOUND_DRAFT', aiMeta: { missingInfo: ['수량', '납기'] } },
      { direction: 'INBOUND', aiMeta: null },
    ]),
    conv('c1', [{ direction: 'INBOUND', aiMeta: { intakeReason: 'unknown' } }]),
    conv('c3', [{ direction: 'INBOUND', aiMeta: { intakeReason: 'weird' } }]),
  ])
  const { gaps } = await listKnowledgeGaps('s1')
  expect(gaps.map((g) => g.conversationId)).toEqual(['c1', 'c2', 'c3']) // id 쿼리 순서 유지
  expect(gaps[0]).toMatchObject({ reason: 'FAQ_UNANSWERED', missingInfo: [] })
  expect(gaps[1]).toMatchObject({ reason: 'MISSING_INFO', missingInfo: ['수량', '납기'] })
  expect(gaps[2]!.reason).toBe('MISSING_INFO') // 허용 밖 intakeReason 은 무시
  expect(Object.keys(gaps[1]!).sort()).toEqual(
    [
      'brandId',
      'category',
      'conversationId',
      'createdAt',
      'gapAt',
      'missingInfo',
      'reason',
      'summary',
    ].sort()
  )
})

test('항목별 해결 건수 — 처리 시각이 gap 이후인 것만 센다', async () => {
  raw.mockResolvedValueOnce([{ id: 'k1', n: 2 }])
  expect(await countResolvedGaps('s1')).toEqual(new Map([['k1', 2]]))
  expect(sqls[0]).toContain('"knowledgeGapHandledAt" IS NOT NULL')
  expect(sqls[0]).toContain('"knowledgeGapHandledAt" >= "knowledgeGapAt"')
  expect(sqls[0]).toContain('GROUP BY "knowledgeGapItemId"')
  expect(params[0]).toEqual(['s1'])
})
