/** @jest-environment node */
import { NextRequest, NextResponse } from 'next/server'
import { PATCH } from '../route'
import { POST as TEST } from '../test/route'

const ctx = { role: 'ADMIN' as 'MEMBER' | 'ADMIN' }
jest.mock('@/lib/api-helpers', () => ({
  ...jest.requireActual('@/lib/api-helpers'),
  resolveDeckContext: async () => ({ user: { id: 'u1' }, space: { id: 's1' }, role: ctx.role }),
  assertRole: (role: string) =>
    role === 'MEMBER' ? NextResponse.json({ message: '권한' }, { status: 403 }) : null,
}))
jest.mock('@/lib/billing/entitlement', () => ({ assertDeckWritable: async () => null }))

type Item = {
  id: string
  spaceId: string
  brandId: string | null
  visibility: 'PUBLIC' | 'INTERNAL'
  question: string
  answer: string
  useCount: number
  createdAt: number
}
type Conv = {
  id: string
  spaceId: string
  brandId: string | null
  summary: string | null
  knowledgeGapAt: Date | null
  intake: string | null
}
const state = { items: [] as Item[], conv: null as unknown as Conv, minute: 0 }
const ops: string[] = []
const update = jest.fn()
const auditCreate = jest.fn()

type ItemWhere = {
  id?: string
  spaceId: string
  visibility?: string
  brandId?: string | null
  OR?: { brandId: string | null }[]
}
const matches = (i: Item, w: ItemWhere) =>
  i.spaceId === w.spaceId &&
  (!w.id || i.id === w.id) &&
  (!w.visibility || i.visibility === w.visibility) &&
  (w.brandId === undefined || i.brandId === w.brandId) &&
  (!w.OR || w.OR.some((o) => o.brandId === i.brandId))

jest.mock('@/lib/prisma', () => {
  const p = {
    $queryRaw: async (s: TemplateStringsArray, ...v: unknown[]) => {
      ops.push(`${s.join('?')}|${v.join(',')}`)
      return []
    },
    inquirySettings: {
      findUnique: async () => ({ categories: [], aiEnabled: true, rawRetentionMonths: 12 }),
    },
    inquiryKnowledgeItem: {
      findMany: async ({ where }: { where: ItemWhere }) => {
        ops.push('items')
        return state.items
          .filter((i) => matches(i, where))
          .sort(
            (a, b) =>
              Number(a.brandId !== null) - Number(b.brandId !== null) || a.createdAt - b.createdAt
          )
      },
    },
    inquiryConversation: {
      findFirst: async ({ where }: { where: { id: string; spaceId: string } }) => {
        ops.push('conversation')
        const c = state.conv
        if (c.id !== where.id || c.spaceId !== where.spaceId) return null
        return { ...c, messages: [{ aiMeta: c.intake ? { intakeReason: c.intake } : null }] }
      },
      updateMany: async (a: {
        where: { id: string; spaceId: string; knowledgeGapAt?: Date }
        data: unknown
      }) => {
        update(a)
        const c = state.conv
        const hit =
          c.id === a.where.id &&
          c.spaceId === a.where.spaceId &&
          (!a.where.knowledgeGapAt ||
            c.knowledgeGapAt?.getTime() === a.where.knowledgeGapAt.getTime())
        return { count: hit ? 1 : 0 }
      },
    },
    toolAuditLog: {
      count: async () => state.minute,
      create: async (a: unknown) => auditCreate(a),
    },
    $transaction: async (fn: (t: unknown) => unknown) => fn(p),
  }
  return { prisma: p }
})

const generate = jest.fn()
jest.mock('@/lib/ai/resolve', () => ({
  generateTextForSpace: (...a: unknown[]) => generate(...a),
  resolveSpaceAiProvider: async () => ({ provider: { name: 'anthropic' } }),
}))

const Q1 = '샘플은 신청하시면 보내드려요.'
const Q2 = '샘플 비용은 따로 받지 않아요.'
const GAP = new Date('2026-12-30T01:02:03.456Z')
const item = (id: string, answer: string, extra: Partial<Item> = {}): Item => ({
  id,
  spaceId: 's1',
  brandId: null,
  visibility: 'PUBLIC',
  question: '안내',
  answer,
  useCount: 0,
  createdAt: Number(id.replace(/\D/g, '')) || 0,
  ...extra,
})
const model = (o: Record<string, unknown> = {}) =>
  generate.mockResolvedValue({
    result: {
      content: JSON.stringify({
        answerable: true,
        promise: false,
        confidence: 0.9,
        answer: Q1,
        quotes: [Q1],
        ...o,
      }),
    },
  })
const params = (conversationId = 'c1') => ({ params: Promise.resolve({ conversationId }) })
const req = (method: string, body?: unknown) =>
  new NextRequest('http://localhost/x', {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
const runTest = async (id?: string) => (await TEST(req('POST'), params(id)))!
const patch = async (body: unknown, id?: string) => (await PATCH(req('PATCH', body), params(id)))!

beforeEach(() => {
  jest.clearAllMocks()
  ctx.role = 'ADMIN'
  ops.length = 0
  state.minute = 0
  state.items = [item('k1', Q1), item('k2', Q2)]
  state.conv = {
    id: 'c1',
    spaceId: 's1',
    brandId: null,
    summary: '샘플을 받을 수 있는지 문의',
    knowledgeGapAt: GAP,
    intake: 'unknown',
  }
  model()
})

describe('gap 테스트(C-2)', () => {
  test('통과 — 근거 후보·gapAt·해시, 쓰기 없음', async () => {
    const res = await runTest()
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      kind: 'answer',
      resolveItemIds: ['k1'],
      gapAt: GAP.toISOString(),
      snapshotHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
    expect(JSON.stringify(generate.mock.calls[0]![1])).toContain(state.conv.summary!)
    expect(auditCreate).toHaveBeenCalledTimes(1)
    expect(update).not.toHaveBeenCalled()
  })

  test('후보 정렬 — quote 많이 담은 순 → 공통 → 오래된 순', async () => {
    state.conv.brandId = 'bX'
    state.items = [
      item('k3', Q1, { brandId: 'bX' }),
      item('k4', Q1),
      item('k5', `${Q1} ${Q2}`, { brandId: 'bX' }),
      item('k6', Q2),
      item('k7', `${Q1} ${Q2}`, { brandId: 'bY' }),
    ]
    model({ quotes: [Q1, Q2] })
    expect(await (await runTest()).json()).toMatchObject({
      resolveItemIds: ['k5', 'k4', 'k6', 'k3'],
    })
  })

  test('후보 0개면 noResolve', async () => {
    // 근거가 항목 경계에 걸침
    state.items = [item('k1', '앞 문장입니다.'), item('k2', '뒤 문장입니다.', { question: '둘' })]
    const span = '앞 문장입니다. ### 둘 뒤 문장입니다.'
    model({ answer: '뒤 문장입니다.', quotes: [span] })
    expect(await (await runTest()).json()).toMatchObject({
      kind: 'answer',
      resolveItemIds: [],
      noResolve: true,
    })
  })

  test.each<[string, () => void, number]>([
    ['요약 없음', () => (state.conv.summary = null), 400],
    ['MISSING_INFO', () => (state.conv.intake = null), 400],
    ['gap 없음', () => (state.conv.knowledgeGapAt = null), 400],
    ['다른 공간 문의', () => (state.conv.spaceId = 's2'), 404],
    ['MEMBER', () => (ctx.role = 'MEMBER'), 403],
  ])('%s → 거절, 예약·AI 없음', async (_n, arrange, status) => {
    arrange()
    expect((await runTest()).status).toBe(status)
    expect(generate).not.toHaveBeenCalled()
    expect(auditCreate).not.toHaveBeenCalled()
  })

  test('요청 제한 429', async () => {
    state.minute = 10
    expect((await runTest()).status).toBe(429)
    expect(generate).not.toHaveBeenCalled()
  })
})

describe('해결 처리(C-3)', () => {
  // 테스트 API 가 준 값을 그대로 돌려보낸다
  const tested = async () => {
    const { gapAt, snapshotHash } = await (await runTest()).json()
    ops.length = 0
    return { handled: true, itemId: 'k1', gapAt, snapshotHash }
  }

  test('해결 — 잠금 먼저, gapAt 조건부 갱신, 근거 기록', async () => {
    const body = await tested()
    expect((await patch(body)).status).toBe(200)
    expect(ops[0]).toContain('pg_advisory_xact_lock')
    expect(ops[0]).toContain('|inquiry-knowledge:s1')
    expect(update).toHaveBeenCalledWith({
      where: {
        id: 'c1',
        spaceId: 's1',
        knowledgeGapAt: GAP,
        summary: '샘플을 받을 수 있는지 문의',
        brandId: null,
      },
      data: { knowledgeGapHandledAt: expect.any(Date), knowledgeGapItemId: 'k1' },
    })
  })

  test('useCount 만 바뀌면 통과', async () => {
    const body = await tested()
    state.items[0]!.useCount = 7
    expect((await patch(body)).status).toBe(200)
  })

  test.each<[string, () => void]>([
    ['선택 항목 수정', () => (state.items[0]!.answer += ' 끝')],
    ['선택 항목 삭제', () => state.items.shift()],
    ['선택 항목 내부 전환', () => (state.items[0]!.visibility = 'INTERNAL')],
    ['다른 공개 항목 수정', () => (state.items[1]!.answer = '바뀜')],
    ['다른 공개 항목 삭제', () => state.items.pop()],
    ['새 금액 항목', () => state.items.push(item('k9', '1,000원이에요.'))],
    ['요약 변경', () => (state.conv.summary = '다른 요약')],
    ['새 gap', () => (state.conv.knowledgeGapAt = new Date())],
  ])('%s → 409', async (_n, change) => {
    const body = await tested()
    change()
    const res = await patch(body)
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({
      message: '테스트 뒤에 내용이 바뀌었어요. 다시 테스트해 주세요',
    })
  })

  test.each<[string, Partial<Item> | null, number]>([
    ['다른 공간', { spaceId: 's2' }, 404],
    ['없는', null, 404],
    ['내부', { visibility: 'INTERNAL' }, 400],
    ['범위 밖 브랜드', { brandId: 'bY' }, 400],
  ])('%s itemId → 거절, 갱신 없음', async (_n, extra, status) => {
    if (extra) state.items.push(item('x9', '다른 안내 문장이에요.', extra))
    const body = await tested()
    expect((await patch({ ...body, itemId: 'x9' })).status).toBe(status)
    expect(update).not.toHaveBeenCalled()
  })

  test.each<[string, Record<string, unknown>]>([
    ['snapshotHash 누락', { snapshotHash: undefined }],
    ['gapAt 누락', { gapAt: undefined }],
    ['gapAt 형식 오류', { gapAt: 'yesterday' }],
  ])('%s → 400', async (_n, extra) => {
    const body = await tested()
    expect((await patch({ ...body, ...extra })).status).toBe(400)
    expect(update).not.toHaveBeenCalled()
  })

  test.each([
    ['무시', true],
    ['되돌리기', false],
  ])('%s 는 itemId 를 비운다', async (_n, handled) => {
    expect((await patch({ handled })).status).toBe(200)
    expect(update).toHaveBeenCalledWith({
      where: { id: 'c1', spaceId: 's1' },
      data: {
        knowledgeGapHandledAt: handled ? expect.any(Date) : null,
        knowledgeGapItemId: null,
      },
    })
  })

  test.each([true, false])('무시 + gapAt(같은 gap %s) — 조건부 갱신, 다르면 409', async (same) => {
    const gapAt = same ? GAP.toISOString() : '2026-12-01T00:00:00.000Z'
    const res = await patch({ handled: true, gapAt })
    expect(res.status).toBe(same ? 200 : 409)
    expect(update.mock.calls[0]![0].where).toEqual({
      id: 'c1',
      spaceId: 's1',
      knowledgeGapAt: new Date(gapAt),
    })
    if (!same) {
      expect(await res.json()).toMatchObject({ code: 'GAP_STALE', gapAt: GAP.toISOString() })
    }
  })

  test('없는 문의는 gapAt 이 있어도 404', async () => {
    expect((await patch({ handled: true, gapAt: GAP.toISOString() }, 'nope')).status).toBe(404)
  })
})
