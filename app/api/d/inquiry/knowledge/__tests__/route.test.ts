/** @jest-environment node */
import { NextRequest, NextResponse } from 'next/server'
import { GET, POST } from '../route'
import { PATCH, DELETE } from '../[id]/route'
import { PATCH as GAP_PATCH } from '../gaps/[conversationId]/route'
import { PUT as BRAND_PUT } from '../../brand-settings/route'

const ctx = { role: 'ADMIN' as 'MEMBER' | 'ADMIN', writeBlocked: false }
jest.mock('@/lib/api-helpers', () => ({
  ...jest.requireActual('@/lib/api-helpers'),
  resolveDeckContext: async (_id: string, opts?: { write?: boolean }) =>
    opts?.write && ctx.writeBlocked
      ? { error: NextResponse.json({ message: '구독 만료' }, { status: 402 }) }
      : { user: { id: 'u1' }, space: { id: 's1' }, role: ctx.role },
}))

type Row = {
  useCount?: number
  lastUsedAt?: Date | null
  updatedAt?: Date
  sourceConversationId?: string | null
  id: string
  brandId: string | null
  visibility: 'PUBLIC' | 'INTERNAL'
  question: string
  answer: string
}
const state = { items: [] as Row[] }
const lockSql: string[] = []
const p = {
  brand: {
    findFirst: jest.fn(async ({ where }: { where: { id: string } }) =>
      where.id === 'bX' || where.id === 'bY' ? { id: where.id } : null
    ),
    findMany: jest.fn(async () => [{ id: 'bX' }, { id: 'bY' }]),
  },
  inquiryKnowledgeItem: {
    findMany: jest.fn(async () => state.items),
    create: jest.fn(async ({ data }: { data: Row }) => ({
      ...data,
      id: 'new1',
      useCount: 0,
      lastUsedAt: null,
      updatedAt: new Date('2026-12-02T00:00:00Z'),
      sourceConversationId: null,
    })),
    updateMany: jest.fn(async () => ({ count: 1 })),
    deleteMany: jest.fn(async () => ({ count: 1 })),
    findUniqueOrThrow: jest.fn(async () => ({
      id: 'i1',
      brandId: null,
      visibility: 'PUBLIC',
      question: 'q',
      answer: 'a',
      useCount: 0,
      lastUsedAt: null,
      updatedAt: new Date('2026-12-02T00:00:00Z'),
      sourceConversationId: null,
    })),
  },
  inquiryConversation: {
    updateMany: jest.fn(async () => ({ count: 1 })),
    findFirst: jest.fn(async (): Promise<{ id: string } | null> => ({ id: 'c1' })),
  },
  inquiryBrandSetting: {
    findFirst: jest.fn(async () => null),
    create: jest.fn(async ({ data }: { data: unknown }) => ({
      ...(data as object),
      requiredInfo: [],
    })),
    update: jest.fn(),
  },
  $queryRaw: jest.fn(async (strings: TemplateStringsArray, ...v: unknown[]): Promise<unknown[]> => {
    lockSql.push(strings.join('?') + '|' + v.join(','))
    return []
  }),
  $transaction: async (fn: (t: unknown) => unknown) => fn(p),
}
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return p
  },
}))

const req = (method: string, body?: unknown, url = 'http://localhost/api/d/inquiry/knowledge') =>
  new NextRequest(url, { method, body: body === undefined ? undefined : JSON.stringify(body) })
const idParams = (id: string) => ({ params: Promise.resolve({ id }) })
const input = (over: Record<string, unknown> = {}) => ({
  visibility: 'PUBLIC',
  brandId: null,
  question: '배송은?',
  answer: '3일 걸려요',
  ...over,
})
const row = (
  id: string,
  brandId: string | null,
  visibility: 'PUBLIC' | 'INTERNAL',
  len: number
): Row => ({
  id,
  brandId,
  visibility,
  question: 'q',
  answer: 'a'.repeat(len),
  useCount: 0,
  lastUsedAt: null,
  updatedAt: new Date('2026-12-02T00:00:00Z'),
  sourceConversationId: null,
})

beforeEach(() => {
  jest.clearAllMocks()
  ctx.role = 'ADMIN'
  ctx.writeBlocked = false
  state.items = []
  lockSql.length = 0
})

describe('권한·브랜드', () => {
  test('MEMBER 는 GET·POST·PATCH·DELETE 모두 403, 쓰기 없음', async () => {
    ctx.role = 'MEMBER'
    expect((await GET())!.status).toBe(403)
    expect((await POST(req('POST', input())))!.status).toBe(403)
    expect((await PATCH(req('PATCH', input()), idParams('i1')))!.status).toBe(403)
    expect((await DELETE(req('DELETE'), idParams('i1')))!.status).toBe(403)
    expect(p.inquiryKnowledgeItem.create).not.toHaveBeenCalled()
  })
  test('다른 Space 브랜드 → 404', async () => {
    const res = await POST(req('POST', input({ brandId: 'other' })))
    expect(res!.status).toBe(404)
    expect(p.inquiryKnowledgeItem.create).not.toHaveBeenCalled()
  })
  test('쓰기 차단 Space — POST·PATCH·DELETE·gaps PATCH 모두 거부', async () => {
    ctx.writeBlocked = true
    const gap = { params: Promise.resolve({ conversationId: 'c1' }) }
    expect((await POST(req('POST', input())))!.status).toBe(402)
    expect((await PATCH(req('PATCH', input()), idParams('i1')))!.status).toBe(402)
    expect((await DELETE(req('DELETE'), idParams('i1')))!.status).toBe(402)
    expect((await GAP_PATCH(req('PATCH', { handled: true }), gap))!.status).toBe(402)
    expect(p.inquiryKnowledgeItem.create).not.toHaveBeenCalled()
    expect(p.inquiryConversation.updateMany).not.toHaveBeenCalled()
  })
})

describe('공개 항목 개인정보', () => {
  test('전화번호 → 422 CONTACTS_CONFIRM, confirmContacts 면 201', async () => {
    const body = input({ answer: '문의: 010-1234-5678' })
    const res = await POST(req('POST', body))
    expect(res!.status).toBe(422)
    expect(await res!.json()).toMatchObject({
      code: 'CONTACTS_CONFIRM',
      contacts: ['010-1234-5678'],
    })
    expect(p.inquiryKnowledgeItem.create).not.toHaveBeenCalled()
    expect((await POST(req('POST', { ...body, confirmContacts: true })))!.status).toBe(201)
  })
  test('이메일도 422', async () => {
    const res = await POST(req('POST', input({ answer: 'a@b.co 로 문의' })))
    expect(res!.status).toBe(422)
  })
  test('주민번호 형태 → 400 (confirmContacts 로도 못 넘김)', async () => {
    const res = await POST(req('POST', input({ answer: '900101-1234567', confirmContacts: true })))
    expect(res!.status).toBe(400)
  })
  test('내부 항목은 연락처·주민번호 형태도 통과', async () => {
    const a = await POST(req('POST', input({ visibility: 'INTERNAL', answer: '010-1234-5678' })))
    const b = await POST(req('POST', input({ visibility: 'INTERNAL', answer: '900101-1234567' })))
    expect([a!.status, b!.status]).toEqual([201, 201])
  })
  test('PATCH 도 같은 검사', async () => {
    state.items = [row('i1', null, 'PUBLIC', 10)]
    const res = await PATCH(req('PATCH', input({ answer: '010-1234-5678' })), idParams('i1'))
    expect(res!.status).toBe(422)
  })
})

describe('상한', () => {
  test('공통 공개 6,000자 + 브랜드X 공개 4,500자 POST → 409 KNOWLEDGE_TOTAL', async () => {
    state.items = [row('c1', null, 'PUBLIC', 6000)]
    const res = await POST(req('POST', input({ brandId: 'bX', answer: 'a'.repeat(1900) })))
    expect(res!.status).toBe(201) // 1,900자는 통과(합계 ~7,900)
    state.items = [
      row('c1', null, 'PUBLIC', 6000),
      row('x1', 'bX', 'PUBLIC', 2000),
      row('x2', 'bX', 'PUBLIC', 2000),
    ]
    const over = await POST(req('POST', input({ brandId: 'bX', answer: 'a'.repeat(1000) })))
    expect(over!.status).toBe(409)
    expect(await over!.json()).toMatchObject({
      code: 'KNOWLEDGE_TOTAL',
      brandId: 'bX',
      visibility: 'PUBLIC',
    })
    expect(p.inquiryKnowledgeItem.create).toHaveBeenCalledTimes(1)
  })
  test('301번째 항목 → 409 KNOWLEDGE_LIMIT', async () => {
    state.items = Array.from({ length: 300 }, (_, i) => ({ ...row(`i${i}`, null, 'INTERNAL', 1) }))
    const res = await POST(req('POST', input({ visibility: 'INTERNAL' })))
    expect(res!.status).toBe(409)
    expect(await res!.json()).toMatchObject({ code: 'KNOWLEDGE_LIMIT' })
  })
  test('PATCH 로 공개 항목을 브랜드X → 공통으로 옮겨 브랜드Y 합계가 넘으면 409', async () => {
    state.items = [
      row('m', 'bX', 'PUBLIC', 2000),
      row('y1', 'bY', 'PUBLIC', 2000),
      row('y2', 'bY', 'PUBLIC', 2000),
      row('y3', 'bY', 'PUBLIC', 2000),
      row('y4', 'bY', 'PUBLIC', 2000),
    ]
    const res = await PATCH(
      req('PATCH', input({ brandId: null, answer: 'a'.repeat(2000) })),
      idParams('m')
    )
    expect(res!.status).toBe(409)
    expect(await res!.json()).toMatchObject({ code: 'KNOWLEDGE_TOTAL', brandId: 'bY' })
    expect(p.inquiryKnowledgeItem.updateMany).not.toHaveBeenCalled()
  })
  test('이미 12,000자(상한 초과)인 공개 목록에서 한 항목을 줄이는 PATCH → 200', async () => {
    state.items = [
      row('big', null, 'PUBLIC', 4000),
      row('b2', null, 'PUBLIC', 4000),
      row('b3', null, 'PUBLIC', 4000),
    ]
    const res = await PATCH(req('PATCH', input({ answer: 'a'.repeat(2000) })), idParams('big'))
    expect(res!.status).toBe(200)
  })
  test('이미 넘은 상태에서 늘리는 PATCH 는 409', async () => {
    state.items = [
      row('i1', null, 'PUBLIC', 5000),
      row('b2', null, 'PUBLIC', 5000),
      row('s', null, 'PUBLIC', 1000),
    ]
    const res = await PATCH(req('PATCH', input({ answer: 'a'.repeat(1500) })), idParams('s'))
    expect(res!.status).toBe(409)
  })
  test('POST·PATCH·DELETE 모두 같은 Space 락을 잡는다', async () => {
    state.items = [row('i1', null, 'PUBLIC', 10)]
    await POST(req('POST', input()))
    await PATCH(req('PATCH', input()), idParams('i1'))
    await DELETE(req('DELETE'), idParams('i1'))
    const locks = lockSql.filter((s) => s.includes('pg_advisory_xact_lock'))
    expect(locks).toHaveLength(3)
    expect(locks.every((s) => s.endsWith('inquiry-knowledge:s1'))).toBe(true)
  })
  test('없는 항목 PATCH·DELETE → 404', async () => {
    expect((await PATCH(req('PATCH', input()), idParams('nope')))!.status).toBe(404)
    expect((await DELETE(req('DELETE'), idParams('nope')))!.status).toBe(404)
  })
})

describe('sourceConversationId', () => {
  test('같은 Space 문의면 처리 완료 시각을 같이 찍는다', async () => {
    const res = await POST(req('POST', input({ sourceConversationId: 'c1' })))
    expect(res!.status).toBe(201)
    expect(p.inquiryConversation.updateMany).toHaveBeenCalledWith({
      where: { id: 'c1', spaceId: 's1' },
      data: { knowledgeGapHandledAt: expect.any(Date), knowledgeGapItemId: null },
    })
  })
  test('공개 항목이면 해결 근거로 새 항목을 기록한다', async () => {
    await POST(req('POST', input({ sourceConversationId: 'c1' })))
    expect(p.inquiryConversation.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'c1', spaceId: 's1' },
      data: { knowledgeGapItemId: 'new1' },
    })
  })
  test('내부 항목은 처리만 하고 옛 근거를 비운다', async () => {
    await POST(req('POST', input({ visibility: 'INTERNAL', sourceConversationId: 'c1' })))
    expect(p.inquiryConversation.updateMany).toHaveBeenCalledTimes(1)
    expect(p.inquiryConversation.updateMany).toHaveBeenCalledWith({
      where: { id: 'c1', spaceId: 's1' },
      data: { knowledgeGapHandledAt: expect.any(Date), knowledgeGapItemId: null },
    })
  })
  test('deferGapResolve 는 출처만 저장하고 gap 을 열어 둔다', async () => {
    const res = await POST(
      req('POST', input({ sourceConversationId: 'c1', deferGapResolve: true }))
    )
    expect(res!.status).toBe(201)
    expect(p.inquiryConversation.updateMany).not.toHaveBeenCalled()
    const { data } = p.inquiryKnowledgeItem.create.mock.calls[0]![0]
    expect(data).toMatchObject({ sourceConversationId: 'c1' })
    expect(data).not.toHaveProperty('deferGapResolve')
  })
  test('deferGapResolve 여도 다른 Space 문의는 404', async () => {
    p.inquiryConversation.findFirst.mockResolvedValueOnce(null)
    const res = await POST(
      req('POST', input({ sourceConversationId: 'foreign', deferGapResolve: true }))
    )
    expect(res!.status).toBe(404)
    expect(p.inquiryKnowledgeItem.create).not.toHaveBeenCalled()
  })
  test('다른 Space 문의 → 404, 항목 생성 없음', async () => {
    p.inquiryConversation.updateMany.mockResolvedValueOnce({ count: 0 })
    const res = await POST(req('POST', input({ sourceConversationId: 'foreign' })))
    expect(res!.status).toBe(404)
    expect(p.inquiryKnowledgeItem.create).not.toHaveBeenCalled()
  })
})

describe('POST — gapAt(바로 해결)', () => {
  const GAP = '2026-12-30T01:02:03.456Z'
  const body = input({ visibility: 'INTERNAL', sourceConversationId: 'c1', gapAt: GAP })

  test('gap 이 그대로면 조건부 갱신 뒤 생성', async () => {
    expect((await POST(req('POST', body)))!.status).toBe(201)
    expect(p.inquiryConversation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'c1', spaceId: 's1', knowledgeGapAt: new Date(GAP) },
      })
    )
    const data = (p.inquiryKnowledgeItem.create.mock.calls[0] as unknown as [{ data: object }])[0]
      .data
    expect(data).not.toHaveProperty('gapAt')
  })

  const NEXT = new Date('2026-12-31T00:00:00.000Z')
  test.each<[string, Date | null, string | null]>([
    ['새 질문이 열려 있음', null, NEXT.toISOString()],
    ['이미 처리됨', NEXT, null],
  ])('409 GAP_STALE(%s) — 지금 gapAt, 항목을 만들지 않는다', async (_n, handledAt, expected) => {
    p.inquiryConversation.updateMany.mockResolvedValueOnce({ count: 0 })
    p.inquiryConversation.findFirst.mockResolvedValueOnce({
      id: 'c1',
      knowledgeGapAt: NEXT,
      knowledgeGapHandledAt: handledAt,
      rawPurgedAt: null,
      status: 'RECEIVED',
    } as { id: string })
    const res = await POST(req('POST', body))
    expect(res!.status).toBe(409)
    expect(await res!.json()).toMatchObject({ code: 'GAP_STALE', gapAt: expected })
    expect(p.inquiryKnowledgeItem.create).not.toHaveBeenCalled()
  })

  test('없는 문의면 404', async () => {
    p.inquiryConversation.updateMany.mockResolvedValueOnce({ count: 0 })
    p.inquiryConversation.findFirst.mockResolvedValueOnce(null)
    expect((await POST(req('POST', body)))!.status).toBe(404)
  })
})

describe('GET', () => {
  test('항목·gapCount·nearLimit(공개 합계 ≥8,000자 조합)', async () => {
    state.items = [row('c', null, 'PUBLIC', 5000), row('x', 'bX', 'PUBLIC', 3500)]
    p.$queryRaw.mockResolvedValueOnce([{ n: 4 }]).mockResolvedValueOnce([{ id: 'c', n: 2 }])
    const res = await GET()
    const body = await res!.json()
    expect(body.gapCount).toBe(4)
    expect(body.items).toHaveLength(2)
    expect(body.items.map((i: { resolvedGapCount: number }) => i.resolvedGapCount)).toEqual([2, 0])
    expect(body.nearLimit).toEqual([{ brandId: 'bX', length: expect.any(Number) }])
  })
})

describe('gaps PATCH', () => {
  const gap = (id: string) => ({ params: Promise.resolve({ conversationId: id }) })
  test('handled false → null 로 복구, true → 시각', async () => {
    await GAP_PATCH(req('PATCH', { handled: false }), gap('c1'))
    expect(p.inquiryConversation.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'c1', spaceId: 's1' },
      data: { knowledgeGapHandledAt: null, knowledgeGapItemId: null },
    })
    await GAP_PATCH(req('PATCH', { handled: true }), gap('c1'))
    expect(p.inquiryConversation.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'c1', spaceId: 's1' },
      data: { knowledgeGapHandledAt: expect.any(Date), knowledgeGapItemId: null },
    })
  })
  test('다른 Space 문의 → 404', async () => {
    p.inquiryConversation.updateMany.mockResolvedValueOnce({ count: 0 })
    expect((await GAP_PATCH(req('PATCH', { handled: true }), gap('x')))!.status).toBe(404)
  })
})

test('brand-settings PUT 은 publicFaqMd·knowledgeMd 를 400 으로 거부하고 저장하지 않는다', async () => {
  const res = await BRAND_PUT(
    req('PUT', { brandId: null, publicFaqMd: 'x', knowledgeMd: 'y', signatureMd: 's' })
  )
  expect(res!.status).toBe(400)
  expect(p.inquiryBrandSetting.create).not.toHaveBeenCalled()
  expect(p.inquiryBrandSetting.update).not.toHaveBeenCalled()
})
