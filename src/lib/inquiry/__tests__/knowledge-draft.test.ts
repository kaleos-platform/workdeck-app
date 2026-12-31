import {
  applyDraft,
  DRAFT_ITEM_ID,
  hasTemplatePlaceholder,
  KNOWLEDGE_ANSWER_TEMPLATE,
  knowledgeSnapshotHash,
  type DraftSourceItem,
  type KnowledgeDraft,
} from '../knowledge-draft'

const item = (
  id: string,
  brandId: string | null,
  day: number,
  visibility: 'PUBLIC' | 'INTERNAL' = 'PUBLIC'
): DraftSourceItem => ({
  id,
  brandId,
  visibility,
  question: `q-${id}`,
  answer: `a-${id}`,
  createdAt: new Date(Date.UTC(2026, 0, day)),
})

// 일부러 섞어 둔다 — 순서는 applyDraft 가 정한다
const ITEMS = [
  item('b3', 'B', 6),
  item('c2', null, 4),
  item('a1', 'A', 3),
  item('c1', null, 1),
  item('b1', 'B', 2),
  item('secret', null, 2, 'INTERNAL'),
]

const draft = (over: Partial<KnowledgeDraft> = {}): KnowledgeDraft => ({
  visibility: 'PUBLIC',
  brandId: null,
  question: '새 주제',
  answer: '새 안내',
  ...over,
})

const ids = (d: KnowledgeDraft, scope: string | null) =>
  applyDraft(ITEMS, d, scope)?.map((i) => i.id)

describe('applyDraft', () => {
  it('수정 항목은 같은 자리에서 바꾸고 옛 사본을 남기지 않는다', () => {
    const out = applyDraft(ITEMS, draft({ editingId: 'c1' }), null)!
    expect(out.map((i) => i.id)).toEqual(['c1', 'c2'])
    expect(out[0]).toEqual({
      id: 'c1',
      brandId: null,
      visibility: 'PUBLIC',
      question: '새 주제',
      answer: '새 안내',
    })
  })

  it('새 공통 항목은 공통 그룹 끝(브랜드 항목 앞)', () => {
    expect(ids(draft(), 'B')).toEqual(['c1', 'c2', DRAFT_ITEM_ID, 'b1', 'b3'])
  })

  it('새 브랜드 항목은 맨 끝', () => {
    expect(ids(draft({ brandId: 'B' }), 'B')).toEqual(['c1', 'c2', 'b1', 'b3', DRAFT_ITEM_ID])
  })

  it('브랜드를 바꾸면 원래 createdAt 자리로 들어간다', () => {
    expect(ids(draft({ editingId: 'a1', brandId: 'B' }), 'B')).toEqual([
      'c1',
      'c2',
      'b1',
      'a1',
      'b3',
    ])
    expect(ids(draft({ editingId: 'a1' }), null)).toEqual(['c1', 'a1', 'c2'])
    expect(ids(draft({ editingId: 'c2', brandId: 'B' }), 'B')).toEqual(['c1', 'b1', 'c2', 'b3'])
  })

  it('브랜드 초안은 범위를 초안 브랜드에 맞춘다', () => {
    expect(ids(draft({ editingId: 'c1', brandId: 'A' }), 'B')).toEqual(['c2', 'c1', 'a1'])
    expect(ids(draft({ brandId: 'A' }), null)).toEqual(['c1', 'c2', 'a1', DRAFT_ITEM_ID])
  })

  it('createdAt 이 같으면 id 순', () => {
    const tied = [item('y', null, 1), item('x', null, 1)]
    const out = applyDraft(tied, draft({ editingId: null }), null)
    expect(out?.map((i) => i.id)).toEqual(['x', 'y', DRAFT_ITEM_ID])
  })

  it('내부 → 공개 수정은 원래 createdAt 자리에 나타난다', () => {
    expect(ids(draft({ editingId: 'secret' }), null)).toEqual(['c1', 'secret', 'c2'])
  })

  it('공통 초안 + 브랜드 범위: 다른 브랜드·내부 항목은 뺀다', () => {
    expect(ids(draft({ editingId: 'c1' }), 'A')).toEqual(['c1', 'c2', 'a1'])
  })

  it('내부 초안은 테스트 불가(null)', () => {
    expect(applyDraft(ITEMS, draft({ visibility: 'INTERNAL' }), null)).toBeNull()
  })

  it('없는 editingId 는 던진다', () => {
    expect(() => applyDraft(ITEMS, draft({ editingId: 'nope' }), null)).toThrow()
  })

  it('입력을 바꾸지 않는다', () => {
    const before = ITEMS.map((i) => ({ ...i }))
    applyDraft(ITEMS, draft({ editingId: 'a1', brandId: 'B' }), 'B')
    applyDraft(ITEMS, draft(), null)
    expect(ITEMS).toEqual(before)
  })
})

describe('hasTemplatePlaceholder', () => {
  it.each(['<핵심 사실>', '<경우 A>', '<경우 B>', '<안내>', '<문장>', '<다음 행동>'])(
    '%s 감지',
    (p) => {
      expect(hasTemplatePlaceholder(`앞 ${p} 뒤`)).toBe(true)
    }
  )

  it('틀 원문은 감지, 보통 꺾쇠 글은 아님', () => {
    expect(KNOWLEDGE_ANSWER_TEMPLATE).toBe(
      [
        '- <핵심 사실>',
        '- <경우 A>: <안내>',
        '- <경우 B>: <안내>',
        '- 안 되는 것: <문장>',
        '- 그래도 안 되면: <다음 행동>',
      ].join('\n')
    )
    expect(hasTemplatePlaceholder(KNOWLEDGE_ANSWER_TEMPLATE)).toBe(true)
    expect(hasTemplatePlaceholder('<b>안내</b> <기타> 핵심 사실')).toBe(false)
  })
})

describe('knowledgeSnapshotHash', () => {
  const items = [
    { id: '1', question: 'ab', answer: 'c' },
    { id: '2', question: 'd', answer: 'e' },
  ]
  const base = knowledgeSnapshotHash('질문', 'A', items)
  const [one, two] = items

  it('sha256 hex, 같은 입력은 같은 값', () => {
    expect(base).toMatch(/^[0-9a-f]{64}$/)
    expect(
      knowledgeSnapshotHash(
        '질문',
        'A',
        items.map((i) => ({ ...i }))
      )
    ).toBe(base)
  })

  it.each([
    ['질문', knowledgeSnapshotHash('다른 질문', 'A', items)],
    ['브랜드', knowledgeSnapshotHash('질문', 'B', items)],
    ['브랜드 없음', knowledgeSnapshotHash('질문', null, items)],
    ['id', knowledgeSnapshotHash('질문', 'A', [{ ...one, id: '9' }, two])],
    ['주제', knowledgeSnapshotHash('질문', 'A', [{ ...one, question: 'x' }, two])],
    ['안내', knowledgeSnapshotHash('질문', 'A', [{ ...one, answer: 'x' }, two])],
    ['삭제', knowledgeSnapshotHash('질문', 'A', [one])],
    ['추가', knowledgeSnapshotHash('질문', 'A', [...items, { id: '3', question: '', answer: '' }])],
    ['순서', knowledgeSnapshotHash('질문', 'A', [two, one])],
    ['경계', knowledgeSnapshotHash('질문', 'A', [{ id: '1', question: 'a', answer: 'bc' }, two])],
  ])('%s 가 바뀌면 달라진다', (_name, hash) => {
    expect(hash).not.toBe(base)
  })

  it('useCount·updatedAt 만 다르면 같다', () => {
    const noisy = items.map((i) => ({ ...i, useCount: 7, updatedAt: new Date() }))
    expect(knowledgeSnapshotHash('질문', 'A', noisy)).toBe(base)
  })
})
