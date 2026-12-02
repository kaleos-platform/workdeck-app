/** 응대 지식 조립 규칙 — 서버(프롬프트)와 화면(합계 표시)이 같은 식을 쓴다. 클라이언트 안전(prisma 없음). */
export type KnowledgeTextItem = { question: string; answer: string }

export const assembleKnowledge = (items: KnowledgeTextItem[]): string =>
  items.map((i) => `### ${i.question}\n${i.answer}`).join('\n\n')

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
