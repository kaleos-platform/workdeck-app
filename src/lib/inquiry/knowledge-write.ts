/**
 * 응대 지식 항목 쓰기 — Space 단위 advisory lock 안에서 개수·합계 상한을 검사하고 쓴다.
 * 상한은 「변경 후 > 상한 AND 변경 후 > 변경 전」일 때만 막는다(이미 넘은 데이터를 줄이는 편집은 허용).
 */
import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { EMAIL_RE, PHONE_RE } from '@/lib/inquiry/ai-triage'
import {
  KNOWLEDGE_LIMITS,
  knowledgeScopeLength,
  knowledgeTotalsOk,
  type KnowledgeItemLite,
} from '@/lib/inquiry/knowledge'

export type KnowledgeWriteResult<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'not_found' }
  | { kind: 'item_limit' }
  | { kind: 'total'; brandId: string | null; visibility: 'PUBLIC' | 'INTERNAL'; length: number }

type Tx = Prisma.TransactionClient

/** 화면이 본 뒤 같은 문의에 새 답 못한 질문이 들어왔다 */
export const GAP_STALE_MESSAGE = '새 질문이 들어와 목록을 새로 고쳤어요'

export const GAP_STATE_SELECT = {
  knowledgeGapAt: true,
  knowledgeGapHandledAt: true,
  rawPurgedAt: true,
  status: true,
} as const

/** 지금 목록에 남아 있는 gap 의 시각(ISO). 처리됐거나 목록에서 빠졌으면 null — 409 에 실어 보낸다 */
export function openGapAt(c: {
  knowledgeGapAt: Date | null
  knowledgeGapHandledAt: Date | null
  rawPurgedAt: Date | null
  status: string
}): string | null {
  const { knowledgeGapAt: at, knowledgeGapHandledAt: handled } = c
  if (!at || c.rawPurgedAt || c.status === 'SPAM_SUSPECTED') return null
  return handled && handled >= at ? null : at.toISOString()
}

export const knowledgeLockKey = (spaceId: string) => `inquiry-knowledge:${spaceId}`

/**
 * @param plan  Space 항목 전부를 받아 변경 전(before, 생성이면 null)·후(after, 삭제면 null) 항목을 돌려준다. null 이면 대상 없음(404).
 * @param write 검사를 통과한 뒤 같은 트랜잭션에서 쓰는 함수
 */
export async function writeKnowledge<T>(
  spaceId: string,
  plan: (
    items: KnowledgeItemLite[]
  ) => { before: KnowledgeItemLite | null; after: KnowledgeItemLite | null } | null,
  write: (tx: Tx) => Promise<T | 'not_found'>
): Promise<KnowledgeWriteResult<T>> {
  return prisma.$transaction(
    async (tx): Promise<KnowledgeWriteResult<T>> => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${knowledgeLockKey(spaceId)}))`
      const items = await tx.inquiryKnowledgeItem.findMany({
        where: { spaceId },
        orderBy: { createdAt: 'asc' },
        select: { id: true, brandId: true, visibility: true, question: true, answer: true },
      })
      const change = plan(items)
      if (!change) return { kind: 'not_found' }
      const { before, after } = change
      if (!before && after && items.length >= KNOWLEDGE_LIMITS.perSpace)
        return { kind: 'item_limit' }

      // 수정이면 제자리 교체(조립 순서 = 오래된 순 유지), 생성이면 맨 뒤, 삭제면 제거
      const ordered = before
        ? items.flatMap((i) => (i.id === before.id ? (after ? [after] : []) : [i]))
        : [...items, after!]

      // 공통 항목이 관련되면 모든 브랜드(+공통만), 아니면 관련 브랜드만 검사
      const touched = [before?.brandId, after?.brandId].filter((b) => b !== undefined)
      let brandIds: (string | null)[]
      if (touched.includes(null)) {
        const brands = await tx.brand.findMany({ where: { spaceId }, select: { id: true } })
        brandIds = [null, ...brands.map((b) => b.id)]
      } else {
        brandIds = [...new Set([null, ...touched])]
      }
      for (const brandId of brandIds) {
        const next = knowledgeTotalsOk(ordered, [brandId])
        if (next.ok) continue
        for (const visibility of ['PUBLIC', 'INTERNAL'] as const) {
          const nextLen = knowledgeScopeLength(ordered, brandId, visibility)
          const limit =
            visibility === 'PUBLIC' ? KNOWLEDGE_LIMITS.publicTotal : KNOWLEDGE_LIMITS.internalTotal
          if (nextLen > limit && nextLen > knowledgeScopeLength(items, brandId, visibility)) {
            return { kind: 'total', brandId, visibility, length: nextLen }
          }
        }
      }

      const value = await write(tx)
      if (value === 'not_found') return { kind: 'not_found' }
      return { kind: 'ok', value }
    },
    { timeout: 15_000, maxWait: 10_000 }
  )
}

const RRN_RE = /\d{6}-?\d{7}/

// 공개 항목 입력 검사 — 주민번호 형태는 차단, 이메일·전화번호는 확인(confirmContacts)을 받는다
export function publicPiiIssue(
  text: string
): { kind: 'RRN' } | { kind: 'CONTACTS'; contacts: string[] } | null {
  if (RRN_RE.test(text)) return { kind: 'RRN' }
  const contacts = [...new Set([...(text.match(EMAIL_RE) ?? []), ...(text.match(PHONE_RE) ?? [])])]
  return contacts.length ? { kind: 'CONTACTS', contacts } : null
}

export const KNOWLEDGE_ITEM_SELECT = {
  id: true,
  brandId: true,
  visibility: true,
  question: true,
  answer: true,
  useCount: true,
  lastUsedAt: true,
  updatedAt: true,
  sourceConversationId: true,
} as const

type ItemRow = Prisma.InquiryKnowledgeItemGetPayload<{ select: typeof KNOWLEDGE_ITEM_SELECT }>

export const serializeKnowledgeItem = (r: ItemRow) => ({
  ...r,
  lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
  updatedAt: r.updatedAt.toISOString(),
})
