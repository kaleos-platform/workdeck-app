/** @jest-environment node */
import {
  assembleKnowledge,
  itemsContainingQuotes,
  knowledgeTexts,
  knowledgeTotalsOk,
  loadKnowledgeItems,
  loadPublicKnowledgeItems,
  recordKnowledgeUse,
  type KnowledgeItemLite,
} from '../knowledge'

const findMany = jest.fn()
const updateMany = jest.fn()
jest.mock('@/lib/prisma', () => ({
  prisma: {
    inquiryKnowledgeItem: {
      findMany: (...a: unknown[]) => findMany(...a),
      updateMany: (...a: unknown[]) => updateMany(...a),
    },
  },
}))

const item = (
  id: string,
  visibility: 'PUBLIC' | 'INTERNAL',
  question: string,
  answer: string,
  brandId: string | null = null
): KnowledgeItemLite => ({ id, brandId, visibility, question, answer })

describe('assembleKnowledge', () => {
  it('항목을 ### 질문 + 답변으로 잇는다', () => {
    expect(
      assembleKnowledge([item('1', 'PUBLIC', 'Q1', 'A1'), item('2', 'PUBLIC', 'Q2', 'A2')])
    ).toBe('### Q1\nA1\n\n### Q2\nA2')
    expect(assembleKnowledge([])).toBe('')
  })
  it('knowledgeTexts: allMd 는 내부 먼저', () => {
    const t = knowledgeTexts([item('1', 'PUBLIC', 'P', 'a'), item('2', 'INTERNAL', 'I', 'b')])
    expect(t.publicMd).toBe('### P\na')
    expect(t.internalMd).toBe('### I\nb')
    expect(t.allMd).toBe('### I\nb\n\n### P\na')
  })
})

describe('itemsContainingQuotes', () => {
  const quote = '결제 확인 후 3~7일 안에 받으실 수 있어요'
  const A = item('A', 'PUBLIC', '배송은 언제 오나요?', `네, ${quote}.`)
  const B = item('B', 'PUBLIC', '교환은요?', '가능해요')
  it('인용이 한 항목에만 있으면 그 항목', () => {
    expect(itemsContainingQuotes([A, B], [quote])).toEqual(['A'])
  })
  it('두 항목 경계에 걸치면 아무것도 세지 않는다', () => {
    const a = item('A', 'PUBLIC', 'Q', '앞부분 문장 끝나는 말')
    const b = item('B', 'PUBLIC', '다음 질문 머리', '답')
    expect(itemsContainingQuotes([a, b], ['끝나는 말 ### 다음 질문 머리'])).toEqual([])
    expect(itemsContainingQuotes([a, b], ['끝나는 말\n\n다음 질문 머리'])).toEqual([])
  })
  it('내부 항목은 무시, 중복 id 없음', () => {
    const I = item('I', 'INTERNAL', 'Q', quote)
    expect(itemsContainingQuotes([I], [quote])).toEqual([])
    expect(itemsContainingQuotes([A], [quote, '배송은 언제 오나요?'])).toEqual(['A'])
  })
})

describe('knowledgeTotalsOk', () => {
  // 조립 길이 = '### ' + q + '\n' + a → q 1자일 때 a 로 맞춘다
  const sized = (id: string, v: 'PUBLIC' | 'INTERNAL', len: number, brandId: string | null) =>
    item(id, v, 'q', 'a'.repeat(len - 6), brandId)
  it('공통 6000 + 브랜드X 4500 → X 공개 초과', () => {
    const r = knowledgeTotalsOk(
      [sized('c', 'PUBLIC', 6000, null), sized('x', 'PUBLIC', 4500, 'X')],
      [null, 'X']
    )
    expect(r).toMatchObject({ ok: false, brandId: 'X', visibility: 'PUBLIC' })
  })
  it('공통만 9000 → ok', () => {
    expect(knowledgeTotalsOk([sized('c', 'PUBLIC', 9000, null)], [null, 'X'])).toEqual({
      ok: true,
    })
  })
  it('내부 20000 초과', () => {
    const r = knowledgeTotalsOk([sized('c', 'INTERNAL', 20001, null)], [null])
    expect(r).toMatchObject({ ok: false, brandId: null, visibility: 'INTERNAL', length: 20001 })
  })
})

describe('loadKnowledgeItems', () => {
  beforeEach(() => findMany.mockReset().mockResolvedValue([]))
  it('brandId 있으면 OR(브랜드, 공통)', async () => {
    await loadKnowledgeItems('s1', 'b1')
    expect(findMany.mock.calls[0][0].where).toEqual({
      spaceId: 's1',
      OR: [{ brandId: 'b1' }, { brandId: null }],
    })
  })
  it('brandId null 이면 공통만', async () => {
    await loadKnowledgeItems('s1', null)
    expect(findMany.mock.calls[0][0].where).toEqual({ spaceId: 's1', brandId: null })
  })
})

describe('recordKnowledgeUse', () => {
  it('사용 횟수 증가', async () => {
    updateMany.mockReset().mockResolvedValue({})
    const now = new Date()
    await recordKnowledgeUse(['a'], now)
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['a'] } },
      data: { useCount: { increment: 1 }, lastUsedAt: now },
    })
  })
  it('실패해도 던지지 않고, 빈 배열은 호출 안 함', async () => {
    updateMany.mockReset().mockRejectedValue(new Error('x'))
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    await expect(recordKnowledgeUse(['a'], new Date())).resolves.toBeUndefined()
    spy.mockRestore()
    updateMany.mockClear()
    await recordKnowledgeUse([], new Date())
    expect(updateMany).not.toHaveBeenCalled()
  })
})

describe('loadPublicKnowledgeItems', () => {
  it('공개 항목만 읽고 실제 brandId 를 돌려준다', async () => {
    findMany.mockResolvedValue([
      { id: 'a', brandId: null, question: 'Q', answer: 'A' },
      { id: 'b', brandId: 'b1', question: 'Q2', answer: 'A2' },
    ])
    const r = await loadPublicKnowledgeItems('s1', 'b1')
    expect(findMany.mock.calls.at(-1)![0].where).toMatchObject({
      spaceId: 's1',
      visibility: 'PUBLIC',
    })
    expect(r.map((i) => [i.id, i.brandId, i.visibility])).toEqual([
      ['a', null, 'PUBLIC'],
      ['b', 'b1', 'PUBLIC'],
    ])
  })
})

describe('publicTotalAfterEdit', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { publicTotalAfterEdit } = require('../knowledge-text')
  const it_ = (id: string, brandId: string | null, vis: string, q = 'q', a = 'aaaa') => ({
    id,
    brandId,
    visibility: vis,
    question: q,
    answer: a,
  })
  const items = [
    it_('c', null, 'PUBLIC'),
    it_('b1', 'B1', 'PUBLIC'),
    it_('b2', 'B2', 'PUBLIC'),
    it_('i', 'B1', 'INTERNAL'),
  ]
  const one = '### q\naaaa'.length

  test('공통 + 해당 브랜드 공개만, 새 항목 포함', () => {
    expect(
      publicTotalAfterEdit(items, {
        brandId: 'B1',
        visibility: 'PUBLIC',
        question: 'q',
        answer: 'aaaa',
      })
    ).toBe(one * 3 + 4)
  })
  test('편집 중 항목은 draft 로 교체', () => {
    expect(
      publicTotalAfterEdit(items, {
        editingId: 'b1',
        brandId: 'B1',
        visibility: 'PUBLIC',
        question: 'q',
        answer: 'aaaa',
      })
    ).toBe(one * 2 + 2)
  })
  test('내부로 옮기면 빠지고, 공통만 보면 브랜드 항목은 세지 않는다', () => {
    expect(
      publicTotalAfterEdit(items, {
        editingId: 'b1',
        brandId: 'B1',
        visibility: 'INTERNAL',
        question: 'q',
        answer: 'a',
      })
    ).toBe(one)
    expect(
      publicTotalAfterEdit(items, {
        brandId: null,
        visibility: 'PUBLIC',
        question: 'q',
        answer: 'aaaa',
      })
    ).toBe(one * 2 + 2)
  })
})
