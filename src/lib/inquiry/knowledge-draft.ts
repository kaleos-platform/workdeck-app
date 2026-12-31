/**
 * 저장 전 답변 테스트 — 편집 중인 초안을 항목 목록에 반영하고, 판정 입력을 해시한다.
 * DB 를 쓰지 않는다. 화면(클라이언트)은 틀·자리표시자를 knowledge-text 에서 가져온다(여기는 node:crypto).
 */
import { createHash } from 'node:crypto'
import type { Prisma } from '@/generated/prisma/client'
import type { KnowledgeItemLite } from '@/lib/inquiry/knowledge'

export { hasTemplatePlaceholder, KNOWLEDGE_ANSWER_TEMPLATE } from '@/lib/inquiry/knowledge-text'

/** 새 항목 초안의 임시 id */
export const DRAFT_ITEM_ID = 'draft'

export type DraftSourceItem = KnowledgeItemLite & { createdAt: Date }

/**
 * applyDraft 의 정렬(공통 먼저 → createdAt → id)과 맞추는 로더용 orderBy.
 * createdAt 이 같을 때 DB 순서가 달라지면 해시가 어긋난다.
 */
export const KNOWLEDGE_ITEM_ORDER_BY: Prisma.InquiryKnowledgeItemOrderByWithRelationInput[] = [
  { brandId: { sort: 'asc', nulls: 'first' } },
  { createdAt: 'asc' },
  { id: 'asc' },
]

export type KnowledgeDraft = {
  editingId?: string | null
  visibility: 'PUBLIC' | 'INTERNAL'
  brandId: string | null
  question: string
  answer: string
}

/**
 * 초안을 저장했다고 치고, 위젯이 scopeBrandId 범위에서 볼 공개 항목(loadPublicKnowledgeItems 순서).
 * items 는 공간의 전체 항목(모든 브랜드·공개·내부) — 브랜드를 바꾼 항목도 원래 createdAt 자리를 찾는다.
 * 내부 초안은 위젯이 안 보므로 null(테스트 불가).
 * 브랜드 초안은 scopeBrandId 를 무시하고 그 브랜드 범위에서 본다.
 */
export function applyDraft(
  items: DraftSourceItem[],
  draft: KnowledgeDraft,
  scopeBrandId: string | null
): KnowledgeItemLite[] | null {
  if (draft.visibility !== 'PUBLIC') return null
  const { editingId, ...fields } = draft
  const scope = draft.brandId ?? scopeBrandId
  if (editingId && !items.some((i) => i.id === editingId))
    throw new Error('[inquiry-knowledge] editingId not in items')

  type Placed = KnowledgeItemLite & { createdAt?: Date }
  const next: Placed[] = editingId
    ? items.map((i) => (i.id === editingId ? { ...i, ...fields } : i))
    : [...items, { id: DRAFT_ITEM_ID, ...fields }]
  // 새 항목은 createdAt 이 없다 = 자기 그룹의 맨 끝
  const at = (i: Placed) => i.createdAt?.getTime() ?? Number.MAX_SAFE_INTEGER

  return next
    .filter((i) => i.visibility === 'PUBLIC' && (i.brandId === null || i.brandId === scope))
    .sort(
      (a, b) =>
        Number(a.brandId !== null) - Number(b.brandId !== null) ||
        at(a) - at(b) ||
        a.id.localeCompare(b.id)
    )
    .map(({ id, brandId, visibility, question, answer }) => ({
      id,
      brandId,
      visibility,
      question,
      answer,
    }))
}

/**
 * 판정 입력 전체(질문·범위·공개 항목 순서/내용)의 해시 — 테스트와 해결 처리 사이의 변경 감지.
 * updatedAt 은 뺀다: 위젯 답변마다 useCount 가 올라 바뀐다.
 */
export function knowledgeSnapshotHash(
  question: string,
  brandId: string | null,
  items: Pick<KnowledgeItemLite, 'id' | 'question' | 'answer'>[]
): string {
  const payload = [question, brandId ?? '', items.map((i) => [i.id, i.question, i.answer])]
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}
