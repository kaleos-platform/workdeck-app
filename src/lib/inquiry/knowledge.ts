/**
 * 응대 지식 항목 — 로더·프롬프트 조립·FAQ 인용 사용 횟수.
 * 공개(PUBLIC)는 FAQ 답변 프롬프트, 내부(INTERNAL)는 접수 후 AI 보조에만 쓴다.
 */
import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { asGapReason } from '@/lib/inquiry/intake-gap'
import { KNOWLEDGE_ITEM_ORDER_BY } from '@/lib/inquiry/knowledge-draft'
import { assembleKnowledge } from '@/lib/inquiry/knowledge-text'

export type KnowledgeItemLite = {
  id: string
  brandId: string | null
  visibility: 'PUBLIC' | 'INTERNAL'
  question: string
  answer: string
}

export const KNOWLEDGE_LIMITS = {
  question: 200,
  answer: 2000,
  publicTotal: 10000,
  internalTotal: 20000,
  perSpace: 300,
} as const

export const norm = (s: string) => s.replace(/\s+/g, ' ').trim()

// 공통(brandId null) 먼저, 같은 범위 안에서는 오래된 순
export async function loadKnowledgeItems(
  spaceId: string,
  brandId: string | null
): Promise<KnowledgeItemLite[]> {
  return prisma.inquiryKnowledgeItem.findMany({
    where: brandId ? { spaceId, OR: [{ brandId }, { brandId: null }] } : { spaceId, brandId: null },
    orderBy: [{ brandId: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }],
    select: { id: true, brandId: true, visibility: true, question: true, answer: true },
  })
}

// 공개 대화창용 — 공개 항목만, 필요한 칼럼만 읽는다
export async function loadPublicKnowledgeItems(
  spaceId: string,
  brandId: string | null,
  client: Pick<Prisma.TransactionClient, 'inquiryKnowledgeItem'> = prisma
): Promise<KnowledgeItemLite[]> {
  const rows = await client.inquiryKnowledgeItem.findMany({
    where: {
      spaceId,
      visibility: 'PUBLIC',
      ...(brandId ? { OR: [{ brandId }, { brandId: null }] } : { brandId: null }),
    },
    orderBy: KNOWLEDGE_ITEM_ORDER_BY,
    select: { id: true, brandId: true, question: true, answer: true },
  })
  return rows.map((r) => ({ ...r, visibility: 'PUBLIC' as const }))
}

export { assembleKnowledge }

export function knowledgeTexts(items: KnowledgeItemLite[]) {
  const publicMd = assembleKnowledge(items.filter((i) => i.visibility === 'PUBLIC'))
  const internalMd = assembleKnowledge(items.filter((i) => i.visibility === 'INTERNAL'))
  const allMd = [internalMd, publicMd].filter(Boolean).join('\n\n')
  return { publicMd, internalMd, allMd }
}

// 인용문 전체가 한 공개 항목 안에 있을 때만 그 항목으로 센다(경계에 걸치면 제외)
export function itemsContainingQuotes(items: KnowledgeItemLite[], quotes: string[]): string[] {
  const qs = quotes.map(norm).filter(Boolean)
  const ids = new Set<string>()
  for (const i of items) {
    if (i.visibility !== 'PUBLIC') continue
    const text = norm(`${i.question} ${i.answer}`)
    if (qs.some((q) => text.includes(q))) ids.add(i.id)
  }
  return [...ids]
}

export async function recordKnowledgeUse(ids: string[], now: Date): Promise<void> {
  if (!ids.length) return
  try {
    await prisma.inquiryKnowledgeItem.updateMany({
      where: { id: { in: ids } },
      data: { useCount: { increment: 1 }, lastUsedAt: now },
    })
  } catch (e) {
    console.error('[inquiry-knowledge] use count failed', e instanceof Error ? e.name : 'unknown')
  }
}

export type TotalsResult =
  | { ok: true }
  | { ok: false; brandId: string | null; visibility: 'PUBLIC' | 'INTERNAL'; length: number }

const LIMIT_OF = {
  PUBLIC: KNOWLEDGE_LIMITS.publicTotal,
  INTERNAL: KNOWLEDGE_LIMITS.internalTotal,
} as const

// 한 브랜드(null=공통만)가 보는 조립 텍스트 길이
export function knowledgeScopeLength(
  items: KnowledgeItemLite[],
  brandId: string | null,
  visibility: 'PUBLIC' | 'INTERNAL'
): number {
  return assembleKnowledge(
    items.filter(
      (i) => i.visibility === visibility && (i.brandId === null || i.brandId === brandId)
    )
  ).length
}

// 현재 상태 1개 검사. 전/후 비교는 호출자 몫.
export function knowledgeTotalsOk(
  items: KnowledgeItemLite[],
  brandIds: (string | null)[]
): TotalsResult {
  for (const brandId of brandIds) {
    for (const visibility of ['PUBLIC', 'INTERNAL'] as const) {
      const length = knowledgeScopeLength(items, brandId, visibility)
      if (length > LIMIT_OF[visibility]) return { ok: false, brandId, visibility, length }
    }
  }
  return { ok: true }
}

// 초안 저장 직후 「답 못한 질문」 표시 동기화 — 필요 정보가 있으면 켜고, 없고 접수 사유도 없으면 끈다.
// knowledgeGapHandledAt 은 건드리지 않는다.
export async function syncKnowledgeGap(
  tx: Pick<Prisma.TransactionClient, 'inquiryConversation'>,
  conversationId: string,
  missingInfo: unknown[],
  inboundMeta: Record<string, unknown>,
  now: Date
): Promise<void> {
  if (missingInfo.length > 0) {
    await tx.inquiryConversation.updateMany({
      where: { id: conversationId, knowledgeGapAt: null },
      data: { knowledgeGapAt: now },
    })
  } else if (!asGapReason(inboundMeta.intakeReason)) {
    await tx.inquiryConversation.updateMany({
      where: { id: conversationId, knowledgeGapAt: { not: null } },
      data: { knowledgeGapAt: null },
    })
  }
}
