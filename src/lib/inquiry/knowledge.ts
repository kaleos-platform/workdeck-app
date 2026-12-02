/**
 * 응대 지식 항목 — 로더·프롬프트 조립·FAQ 인용 사용 횟수.
 * 공개(PUBLIC)는 FAQ 답변 프롬프트, 내부(INTERNAL)는 접수 후 AI 보조에만 쓴다.
 */
import { prisma } from '@/lib/prisma'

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

export const assembleKnowledge = (items: KnowledgeItemLite[]): string =>
  items.map((i) => `### ${i.question}\n${i.answer}`).join('\n\n')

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

type TotalsResult =
  | { ok: true }
  | { ok: false; brandId: string | null; visibility: 'PUBLIC' | 'INTERNAL'; length: number }

// 현재 상태 1개 검사. 전/후 비교는 호출자 몫.
export function knowledgeTotalsOk(
  items: KnowledgeItemLite[],
  brandIds: (string | null)[]
): TotalsResult {
  for (const brandId of brandIds) {
    const scope = items.filter((i) => i.brandId === null || i.brandId === brandId)
    for (const [visibility, limit] of [
      ['PUBLIC', KNOWLEDGE_LIMITS.publicTotal],
      ['INTERNAL', KNOWLEDGE_LIMITS.internalTotal],
    ] as const) {
      const length = assembleKnowledge(scope.filter((i) => i.visibility === visibility)).length
      if (length > limit) return { ok: false, brandId, visibility, length }
    }
  }
  return { ok: true }
}
