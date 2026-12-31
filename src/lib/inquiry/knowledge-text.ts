/** 응대 지식 조립 규칙 — 서버(프롬프트)와 화면(합계 표시)이 같은 식을 쓴다. 클라이언트 안전(prisma 없음). */
export type KnowledgeTextItem = { question: string; answer: string }

export const assembleKnowledge = (items: KnowledgeTextItem[]): string =>
  items.map((i) => `### ${i.question}\n${i.answer}`).join('\n\n')

/** 안내 내용 칸에 넣는 작성 틀. `<…>` 자리표시자가 남으면 테스트·저장을 막는다. */
export const KNOWLEDGE_ANSWER_TEMPLATE = [
  '- <핵심 사실>',
  '- <경우 A>: <안내>',
  '- <경우 B>: <안내>',
  '- 안 되는 것: <문장>',
  '- 그래도 안 되면: <다음 행동>',
].join('\n')

// 틀에 있는 문자열만 본다 — 다른 `<…>` 글은 막지 않는다
const PLACEHOLDER_RE = /<(핵심 사실|경우 A|경우 B|안내|문장|다음 행동)>/

export const hasTemplatePlaceholder = (text: string): boolean => PLACEHOLDER_RE.test(text)

type Scoped = KnowledgeTextItem & {
  id: string
  brandId: string | null
  visibility: 'PUBLIC' | 'INTERNAL'
}

/**
 * 편집 후 공개 FAQ 합계(자). brandId null 이면 공통 항목만 센다.
 * editingId 항목은 draft 값으로 바꿔 계산한다(공개·해당 범위가 아니면 빠진다).
 */
export function publicTotalAfterEdit(
  items: Scoped[],
  draft: {
    editingId?: string
    brandId: string | null
    visibility: 'PUBLIC' | 'INTERNAL'
  } & KnowledgeTextItem
): number {
  const rest = items.filter(
    (i) =>
      i.id !== draft.editingId &&
      i.visibility === 'PUBLIC' &&
      (i.brandId === null || i.brandId === draft.brandId)
  )
  return assembleKnowledge(draft.visibility === 'PUBLIC' ? [...rest, draft] : rest).length
}
