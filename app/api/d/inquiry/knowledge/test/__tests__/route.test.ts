/** @jest-environment node */
import { NextRequest, NextResponse } from 'next/server'
import { POST } from '../route'
import { KNOWLEDGE_ITEM_ORDER_BY } from '@/lib/inquiry/knowledge-draft'

const ctx = { role: 'ADMIN' as 'MEMBER' | 'ADMIN' }
const resolveOpts = jest.fn()
jest.mock('@/lib/api-helpers', () => ({
  ...jest.requireActual('@/lib/api-helpers'),
  resolveDeckContext: async (_id: string, opts?: unknown) => {
    resolveOpts(opts)
    return { user: { id: 'u1' }, space: { id: 's1' }, role: ctx.role }
  },
  assertRole: (role: string) =>
    role === 'MEMBER' ? NextResponse.json({ message: '권한' }, { status: 403 }) : null,
}))
jest.mock('@/lib/billing/entitlement', () => ({ assertDeckWritable: async () => null }))

type Row = {
  id: string
  brandId: string | null
  visibility: 'PUBLIC' | 'INTERNAL'
  question: string
  answer: string
  createdAt: Date
}
const state = {
  items: [] as Row[],
  aiEnabled: true,
  minute: 0,
  day: 0,
  conversation: null as null | { summary: string | null; brandId: string | null },
}
const itemFind = jest.fn()
const convFind = jest.fn()
const auditCreate = jest.fn()
const writeSpy = jest.fn()
jest.mock('@/lib/prisma', () => {
  const writes = {
    inquiryConversation: ['create', 'update', 'updateMany', 'upsert'],
    inquiryChatDailyStat: ['create', 'update', 'updateMany', 'upsert'],
    inquiryKnowledgeItem: ['create', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany'],
    inquiryFollowupLog: ['create', 'update', 'updateMany', 'upsert'],
  }
  const spies = (model: keyof typeof writes) =>
    Object.fromEntries(writes[model].map((m) => [m, (...a: unknown[]) => writeSpy(model, m, ...a)]))
  const tx = {
    $queryRaw: async () => [],
    toolAuditLog: {
      count: async ({ where }: { where: { actorId?: string } }) =>
        where.actorId ? state.minute : state.day,
      create: async (a: unknown) => auditCreate(a),
    },
  }
  return {
    prisma: {
      brand: {
        findFirst: async ({ where }: { where: { id: string } }) =>
          ['bX', 'bY'].includes(where.id) ? { id: where.id } : null,
      },
      inquirySettings: {
        findUnique: async () => ({
          categories: [],
          aiEnabled: state.aiEnabled,
          rawRetentionMonths: 12,
        }),
      },
      inquiryKnowledgeItem: {
        ...spies('inquiryKnowledgeItem'),
        findMany: async (a: unknown) => {
          itemFind(a)
          return state.items
        },
      },
      inquiryConversation: {
        ...spies('inquiryConversation'),
        findFirst: async (a: unknown) => {
          convFind(a)
          return state.conversation
        },
      },
      inquiryChatDailyStat: spies('inquiryChatDailyStat'),
      inquiryFollowupLog: spies('inquiryFollowupLog'),
      $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
    },
  }
})

const generate = jest.fn()
jest.mock('@/lib/ai/resolve', () => ({
  generateTextForSpace: (...a: unknown[]) => generate(...a),
  resolveSpaceAiProvider: async () => ({ provider: { name: 'anthropic' } }),
}))

const FAQ = '샘플은 신청하시면 보내드려요.'
const row = (id: string, answer: string, extra: Partial<Row> = {}): Row => ({
  id,
  brandId: null,
  visibility: 'PUBLIC',
  question: '안내',
  answer,
  createdAt: new Date('2026-12-01T00:00:00Z'),
  ...extra,
})
const draft = (extra: Record<string, unknown> = {}) => ({
  visibility: 'PUBLIC',
  brandId: null,
  question: '샘플',
  answer: FAQ,
  ...extra,
})
const post = async (body: unknown) =>
  (await POST(
    new NextRequest('http://localhost/api/d/inquiry/knowledge/test', {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  ))!
const ask = (extra: Record<string, unknown> = {}) =>
  post({ question: '샘플 받을 수 있나요?', draft: draft(), ...extra })
const model = (o: Record<string, unknown> = {}) =>
  generate.mockResolvedValue({
    result: {
      content: JSON.stringify({
        answerable: true,
        promise: false,
        confidence: 0.9,
        answer: FAQ,
        quotes: [FAQ],
        ...o,
      }),
    },
  })
const prompt = () => JSON.stringify(generate.mock.calls[0]![1])

beforeEach(() => {
  ctx.role = 'ADMIN'
  Object.assign(state, { items: [], aiEnabled: true, minute: 0, day: 0, conversation: null })
  jest.clearAllMocks()
  model()
})
// 어떤 테스트도 예약 행 말고는 쓰지 않는다
afterEach(() => expect(writeSpy).not.toHaveBeenCalled())

test('자동 답변 — 초안이 근거, 쓰기는 예약 1건, 위젯과 같은 정렬', async () => {
  const res = await ask()
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({
    kind: 'answer',
    text: FAQ,
    quotes: [{ itemId: 'draft', isDraft: true }],
  })
  expect(auditCreate).toHaveBeenCalledTimes(1)
  expect(itemFind).toHaveBeenCalledWith(
    expect.objectContaining({ where: { spaceId: 's1' }, orderBy: KNOWLEDGE_ITEM_ORDER_BY })
  )
  expect(resolveOpts).toHaveBeenCalledWith(undefined)
})

test('수정 중인 항목은 제자리에서 바꾸고 isDraft', async () => {
  state.items = [row('k1', '옛 안내 내용이에요.')]
  const res = await ask({ draft: draft({ editingId: 'k1' }) })
  expect(await res.json()).toMatchObject({ quotes: [{ itemId: 'k1', isDraft: true }] })
  expect(prompt()).not.toContain('옛 안내')
})

test('MEMBER 는 403', async () => {
  ctx.role = 'MEMBER'
  expect((await ask()).status).toBe(403)
  expect(generate).not.toHaveBeenCalled()
})

test.each<[string, Record<string, unknown>, number]>([
  ['다른 공간 editingId', { draft: draft({ editingId: 'other' }) }, 404],
  ['다른 공간 초안 브랜드', { draft: draft({ brandId: 'zz' }) }, 404],
  ['다른 공간 범위 브랜드', { scopeBrandId: 'zz' }, 404],
  ['초안 주민번호', { draft: draft({ answer: '900101-1234567 로 문의' }) }, 400],
  ['틀 자리표시자', { draft: draft({ answer: '- <핵심 사실>' }) }, 400],
  ['내부 초안', { draft: draft({ visibility: 'INTERNAL' }) }, 400],
  ['질문 1001자', { question: '가'.repeat(1001) }, 400],
  ['안내 내용 2001자', { draft: draft({ answer: '가'.repeat(2001) }) }, 400],
  ['질문과 conversationId 둘 다', { conversationId: 'c1' }, 400],
  ['둘 다 없음', { question: undefined }, 400],
])('%s → %s, AI 미호출', async (_n, extra, status) => {
  expect((await ask(extra)).status).toBe(status)
  expect(generate).not.toHaveBeenCalled()
  expect(auditCreate).not.toHaveBeenCalled()
})

test('공통 초안도 브랜드 범위 합계가 10,000자를 넘으면 400', async () => {
  state.items = Array.from({ length: 5 }, (_, n) =>
    row(`b${n}`, '가'.repeat(1990), { brandId: 'bX' })
  )
  expect((await ask({ draft: draft({ answer: '가'.repeat(100) }) })).status).toBe(200)
  generate.mockClear()
  const res = await ask({ draft: draft({ answer: '가'.repeat(100) }), scopeBrandId: 'bX' })
  expect(res.status).toBe(400)
  expect(generate).not.toHaveBeenCalled()
})

test('32KB 를 넘으면 413', async () => {
  const res = await post(JSON.stringify({ pad: '가'.repeat(11_000) }))
  expect(res.status).toBe(413)
})

test('연락처는 허용하고 안내 표시', async () => {
  const res = await ask({ draft: draft({ answer: `${FAQ} 전화 02-1234-5678` }) })
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({ kind: 'answer', contactNotice: true })
})

test('AI 꺼짐', async () => {
  state.aiEnabled = false
  expect(await (await ask()).json()).toMatchObject({
    kind: 'handoff',
    reason: 'unavailable',
    detail: 'ai_off',
  })
  expect(auditCreate).not.toHaveBeenCalled()
})

test.each([
  ['rate_limited_minute', 10, 10],
  ['rate_limited_day', 0, 200],
])('%s → 429', async (code, minute, day) => {
  Object.assign(state, { minute, day })
  const res = await ask()
  expect(res.status).toBe(429)
  expect(await res.json()).toMatchObject({ kind: 'error', code })
  expect(generate).not.toHaveBeenCalled()
})

test.each<[string, () => void, Record<string, unknown>]>([
  ['지식에 없음', () => model({ answerable: false }), { kind: 'handoff', reason: 'unknown' }],
  [
    '근거 실패',
    () => model({ quotes: ['지어낸 근거 문장이에요 정말로'] }),
    { kind: 'handoff', reason: 'policy', detail: 'quote_not_found' },
  ],
  [
    '형식 오류',
    () => generate.mockResolvedValue({ result: { content: '{' } }),
    { kind: 'error', code: 'parse' },
  ],
  [
    '공급자 오류',
    () => generate.mockRejectedValue(new Error('x')),
    { kind: 'error', code: 'provider' },
  ],
])('모델 결과: %s', async (_n, arrange, expected) => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  arrange()
  const res = await ask()
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject(expected)
})

describe('conversationId 입력', () => {
  const byId = (extra: Record<string, unknown> = {}) =>
    post({ conversationId: 'c1', draft: draft(), ...extra })

  test('서버의 요약·브랜드를 쓰고 클라이언트 범위는 무시', async () => {
    state.conversation = { summary: '샘플 발송 가능 여부 문의', brandId: 'bX' }
    state.items = [
      row('x', 'X브랜드 안내 문장이에요.', { brandId: 'bX' }),
      row('y', 'Y브랜드 안내 문장이에요.', { brandId: 'bY' }),
    ]
    expect((await byId({ scopeBrandId: 'bY' })).status).toBe(200)
    expect(convFind).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'c1', spaceId: 's1' } })
    )
    expect(prompt()).toContain('질문: 샘플 발송 가능 여부 문의')
    expect(prompt()).toContain('X브랜드')
    expect(prompt()).not.toContain('Y브랜드')
  })

  test.each<[string, typeof state.conversation, Record<string, unknown>, number]>([
    ['없는 문의', null, {}, 404],
    ['요약 없음', { summary: null, brandId: null }, {}, 400],
    ['문의와 다른 브랜드 초안', { summary: '문의', brandId: null }, { brandId: 'bX' }, 400],
  ])('%s → %s', async (_n, conversation, extra, status) => {
    state.conversation = conversation
    expect((await byId({ draft: draft(extra) })).status).toBe(status)
    expect(generate).not.toHaveBeenCalled()
  })
})
