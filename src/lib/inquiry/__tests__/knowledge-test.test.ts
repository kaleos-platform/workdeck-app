/** @jest-environment node */
import { answerChatQuestion } from '../chat-answer'
import { runKnowledgeTest } from '../knowledge-test'
import { judgeVerdict } from '../chat-judge'
import { reserveKnowledgeTest } from '../knowledge-test-rate'
import { DRAFT_ITEM_ID, knowledgeSnapshotHash } from '../knowledge-draft'

type Item = {
  id: string
  brandId: string | null
  visibility: 'PUBLIC'
  question: string
  answer: string
}
type Audit = { spaceId: string; actorId: string; tool: string; createdAt: Date }

const state = { items: [] as Item[], aiEnabled: true, provider: 'anthropic', audits: [] as Audit[] }
const ops: string[] = []
const auditCreate = jest.fn()
let lockDenied: string | null = null

jest.mock('@/lib/account/withdrawn', () => ({ isSpaceOwnerWithdrawing: async () => false }))
jest.mock('@/lib/billing/entitlement', () => ({ assertDeckWritable: async () => lockDenied }))
jest.mock('@/lib/prisma', () => {
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...v: unknown[]) => {
      ops.push('lock:' + v.join(','))
      expect(strings.join('?')).toContain('pg_advisory_xact_lock')
      return []
    },
    toolAuditLog: {
      count: async ({
        where,
      }: {
        where: { spaceId: string; actorId?: string; tool: string; createdAt: { gte: Date } }
      }) => {
        ops.push(where.actorId ? 'count:user' : 'count:space')
        return state.audits.filter(
          (a) =>
            a.spaceId === where.spaceId &&
            a.tool === where.tool &&
            (!where.actorId || a.actorId === where.actorId) &&
            a.createdAt >= where.createdAt.gte
        ).length
      },
      create: async ({ data }: { data: Audit }) => {
        ops.push('create')
        auditCreate(data)
        state.audits.push({ ...data, createdAt: data.createdAt ?? new Date() })
        return data
      },
    },
    inquiryFollowupLog: { count: async () => 0, create: async () => ({}) },
  }
  return {
    prisma: {
      inquiryForm: {
        findUnique: async () => ({ id: 'f1', spaceId: 's1', brandId: null, isActive: true }),
      },
      deckInstance: { findUnique: async () => ({ isActive: true }) },
      inquirySettings: {
        findUnique: async () => ({
          categories: [],
          aiEnabled: state.aiEnabled,
          rawRetentionMonths: 12,
        }),
      },
      inquiryKnowledgeItem: {
        count: async () => state.items.length,
        findMany: async () => state.items,
        updateMany: async () => ({ count: 1 }),
      },
      inquiryChatDailyStat: { upsert: async () => ({}) },
      // 위젯의 금액 항목 count — values[2] 는 MONEY_PATTERN
      $queryRaw: async (_s: TemplateStringsArray, ...v: unknown[]) => [
        {
          count: BigInt(state.items.filter((i) => new RegExp(String(v[2])).test(i.answer)).length),
        },
      ],
      $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
    },
  }
})

const generate = jest.fn()
jest.mock('@/lib/ai/resolve', () => ({
  generateTextForSpace: (...a: unknown[]) => generate(...a),
  resolveSpaceAiProvider: async () => {
    if (state.provider === 'throw') throw new Error('not configured')
    return { provider: { name: state.provider } }
  },
}))

jest.mock('../chat-judge', () => {
  const actual = jest.requireActual('../chat-judge')
  return { ...actual, judgeVerdict: jest.fn(actual.judgeVerdict) }
})

const FAQ = '샘플은 신청하시면 보내드려요.'
const item = (id: string, answer: string, question = '안내'): Item => ({
  id,
  brandId: null,
  visibility: 'PUBLIC',
  question,
  answer,
})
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
const run = (question: string, extra: Partial<Parameters<typeof runKnowledgeTest>[0]> = {}) =>
  runKnowledgeTest({
    spaceId: 's1',
    userId: 'u1',
    question,
    scopeBrandId: null,
    items: state.items,
    hasDraft: false,
    ...extra,
  })

beforeEach(() => {
  process.env.INQUIRY_HMAC_KEY = 'b'.repeat(64)
  delete process.env.VERCEL
  Object.assign(state, {
    items: [item('k1', FAQ)],
    aiEnabled: true,
    provider: 'anthropic',
    audits: [],
  })
  lockDenied = null
  ops.length = 0
  auditCreate.mockReset()
  generate.mockReset()
  model()
})

describe('runKnowledgeTest', () => {
  test('자동 답변 — 근거 항목·스냅샷 해시', async () => {
    expect(await run('샘플 받을 수 있나요?')).toEqual({
      kind: 'answer',
      text: FAQ,
      quotes: [{ text: FAQ, itemId: 'k1', itemTitle: '안내', isDraft: false }],
      snapshotHash: knowledgeSnapshotHash('샘플 받을 수 있나요?', null, state.items),
    })
    expect(generate.mock.calls[0]![2]).toEqual({
      actor: { type: 'user', id: 'u1' },
      workId: 'inquiry',
      requesterUserId: 'u1',
    })
  })

  test.each([
    ['수정 중인 항목', 'k1', 'k1'],
    ['새 항목', DRAFT_ITEM_ID, DRAFT_ITEM_ID],
  ])('%s 이 근거면 isDraft', async (_n, id, draftItemId) => {
    state.items = [item('k0', '다른 항목의 안내 문장이에요.'), item(id, FAQ)]
    const result = await run('샘플?', { hasDraft: true, draftItemId })
    expect(result).toMatchObject({ quotes: [{ itemId: id, isDraft: true }] })
  })

  test('여러 항목에 든 quote 는 quote 를 가장 많이 담은 항목으로', async () => {
    const shared = '공통 안내 문장이 여기에 있어요.'
    state.items = [item('a', shared), item('b', `${shared} ${FAQ}`)]
    model({ quotes: [shared, FAQ] })
    expect(await run('샘플?')).toMatchObject({ quotes: [{ itemId: 'b' }, { itemId: 'b' }] })
  })

  test('담당자 연결에도 quotes 가 있으면 후보 항목', async () => {
    model({ confidence: 0.1, promise: true })
    expect(await run('샘플?')).toMatchObject({
      kind: 'handoff',
      reason: 'promise',
      detail: 'low_confidence',
      modelPromise: true,
      candidateItemIds: ['k1'],
    })
  })

  test.each([
    ['parse', () => generate.mockResolvedValue({ result: { content: 'x' } })],
    ['provider', () => generate.mockRejectedValue(new Error('boom'))],
  ])('모델 %s 오류는 error — 예약 행은 남는다', async (code, arrange) => {
    arrange()
    jest.spyOn(console, 'error').mockImplementation(() => {})
    expect(await run('샘플?')).toMatchObject({ kind: 'error', code })
    expect(auditCreate).toHaveBeenCalledTimes(1)
  })

  test('판정 중 예외는 provider 오류 — 로그에는 이름만', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {})
    jest.mocked(judgeVerdict).mockImplementationOnce(() => {
      throw new TypeError('비밀 원문')
    })
    expect(await run('샘플?')).toMatchObject({ kind: 'error', code: 'provider' })
    expect(JSON.stringify(log.mock.calls)).toContain('TypeError')
    expect(JSON.stringify(log.mock.calls)).not.toContain('비밀 원문')
  })

  test('후보 항목에 저장 안 된 초안 id 는 넣지 않는다', async () => {
    state.items = [item('k1', FAQ), item(DRAFT_ITEM_ID, FAQ)]
    model({ confidence: 0.1 })
    expect(await run('샘플?', { hasDraft: true, draftItemId: DRAFT_ITEM_ID })).toMatchObject({
      candidateItemIds: ['k1'],
    })
  })

  test('시간 초과여도 started 행이 남는다', async () => {
    jest.useFakeTimers()
    jest.spyOn(console, 'error').mockImplementation(() => {})
    generate.mockReturnValue(new Promise(() => {}))
    const pending = run('샘플?')
    await jest.advanceTimersByTimeAsync(6000)
    expect(await pending).toMatchObject({ kind: 'error', code: 'timeout' })
    expect(auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'started', argsSummary: '' })
    )
    jest.useRealTimers()
  })

  test.each([
    ['ai_off', () => (state.aiEnabled = false)],
    ['deck_locked', () => (lockDenied = '구독 만료')],
    ['provider_not_allowed', () => (state.provider = 'claude-cli')],
    ['provider_not_allowed', () => (state.provider = 'throw')],
    ['no_public_items', () => (state.items = [])],
  ])('%s — AI 도 예약도 없다', async (detail, arrange) => {
    arrange()
    expect(await run('샘플?')).toMatchObject({ kind: 'handoff', reason: 'unavailable', detail })
    expect(generate).not.toHaveBeenCalled()
    expect(ops).toEqual([])
  })
})

describe('요청 예약', () => {
  const NOW = new Date('2026-12-31T03:00:00Z') // KST 12:00
  const rows = (n: number, actorId: string, createdAt: Date) =>
    Array.from({ length: n }, () => ({
      spaceId: 's1',
      actorId,
      tool: 'inquiry:knowledge-test',
      createdAt,
    }))

  test('잠금 → 계수 → 기록 순서와 행 내용', async () => {
    expect(await reserveKnowledgeTest('s1', 'u1', NOW)).toBe('ok')
    expect(ops).toEqual(['lock:inquiry-knowledge-test:s1', 'count:user', 'count:space', 'create'])
    expect(auditCreate).toHaveBeenCalledWith({
      spaceId: 's1',
      workId: 'inquiry',
      actorType: 'user',
      actorId: 'u1',
      requesterUserId: 'u1',
      tool: 'inquiry:knowledge-test',
      argsSummary: '',
      outcome: 'started',
      decryptedCredentialIds: [],
      createdAt: NOW,
    })
  })

  test('사용자 1분 10회', async () => {
    state.audits = [
      ...rows(9, 'u1', NOW),
      ...rows(50, 'u2', NOW),
      ...rows(5, 'u1', new Date(NOW.getTime() - 61_000)),
    ]
    expect(await reserveKnowledgeTest('s1', 'u1', NOW)).toBe('ok')
    expect(await reserveKnowledgeTest('s1', 'u1', NOW)).toBe('rate_limited_minute')
  })

  test('공간 하루 200회 — KST 0시부터', async () => {
    state.audits = [
      ...rows(199, 'u2', new Date('2026-12-30T15:00:00Z')),
      ...rows(30, 'u2', new Date('2026-12-30T14:59:59Z')),
    ]
    expect(await reserveKnowledgeTest('s1', 'u1', NOW)).toBe('ok')
    expect(await reserveKnowledgeTest('s1', 'u1', NOW)).toBe('rate_limited_day')
  })

  test('한도 초과면 AI 를 부르지 않는다', async () => {
    state.audits = rows(10, 'u1', new Date())
    expect(await run('샘플?')).toMatchObject({ kind: 'error', code: 'rate_limited_minute' })
    expect(generate).not.toHaveBeenCalled()
  })
})

// 겹친 조건에서 위젯 전체 경로와 테스트 경로의 사유가 같아야 한다
describe('위젯과 사전 검사 순서', () => {
  test.each<[string, string, () => void, string]>([
    ['AI 꺼짐 + 개인정보', 'a@b.com 으로 보내 주세요', () => (state.aiEnabled = false), 'pii'],
    ['항목 0개 + 약속 단어', '재고 있어요?', () => (state.items = []), 'promise'],
    [
      'AI 꺼짐 + 가격(금액 항목 없음)',
      '가격이 얼마예요?',
      () => (state.aiEnabled = false),
      'promise',
    ],
    [
      'AI 꺼짐 + 항목 0개',
      '샘플?',
      () => {
        state.aiEnabled = false
        state.items = []
      },
      'unavailable',
    ],
    ['덱 잠김 + 금액', '1,000원인가요?', () => (lockDenied = '만료'), 'promise'],
    ['허용 안 된 공급자', '샘플?', () => (state.provider = 'claude-cli'), 'unavailable'],
    ['항목 0개', '샘플?', () => (state.items = []), 'unavailable'],
    ['모델 answerable=false', '샘플?', () => model({ answerable: false }), 'unknown'],
    ['낮은 확신', '샘플?', () => model({ confidence: 0.1 }), 'low_confidence'],
  ])('%s → %s', async (_n, question, arrange, reason) => {
    arrange()
    const widget = await answerChatQuestion({
      formUuid: 'u1',
      input: { chatId: '11111111-1111-4111-8111-111111111111', token: 't', question },
      headers: new Headers(),
    })
    const tested = await run(question)
    expect(widget).toMatchObject({ kind: 'intake', reason })
    expect(tested).toMatchObject({ kind: 'handoff', reason })
  })
})
