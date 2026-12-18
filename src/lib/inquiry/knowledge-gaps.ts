/**
 * 답 못한 질문 목록 — AI 가 답하지 못해 접수된 문의를 응대 지식 보강용으로 보여준다.
 * 고객 원문·연락처·FAQ 대화 원문은 내보내지 않는다(요약·카테고리·필요 정보 라벨만).
 */
import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { asGapReason } from '@/lib/inquiry/intake-gap'
import { missingInfoOf } from '@/lib/inquiry/reply-rules'

export const GAP_PAGE_SIZE = 50

export type KnowledgeGap = {
  conversationId: string
  brandId: string | null
  category: string | null
  summary: string | null
  createdAt: string
  reason: 'FAQ_UNANSWERED' | 'MISSING_INFO'
  missingInfo: string[]
}

// 처리(무시)한 뒤 다시 생긴 답 못한 질문(knowledgeGapAt 이 더 늦음)은 다시 보인다 — 두 컬럼 비교라 raw SQL
export async function countKnowledgeGaps(
  spaceId: string,
  opts?: { since?: Date; brandId?: string }
): Promise<number> {
  const extra = opts
    ? Prisma.sql`${opts.since ? Prisma.sql`AND "knowledgeGapAt" >= ${opts.since}` : Prisma.empty}
      ${opts.brandId ? Prisma.sql`AND "brandId" = ${opts.brandId}` : Prisma.empty}`
    : Prisma.empty
  const rows = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM "InquiryConversation"
    WHERE "spaceId" = ${spaceId}
      AND "knowledgeGapAt" IS NOT NULL
      AND "rawPurgedAt" IS NULL
      AND status <> 'SPAM_SUSPECTED'
      AND ("knowledgeGapHandledAt" IS NULL OR "knowledgeGapHandledAt" < "knowledgeGapAt")
      ${extra}`
  return rows[0]?.n ?? 0
}

export async function listKnowledgeGaps(
  spaceId: string,
  page = 1
): Promise<{ gaps: KnowledgeGap[]; total: number }> {
  const offset = (Math.max(1, page) - 1) * GAP_PAGE_SIZE
  const [idRows, total] = await Promise.all([
    prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM "InquiryConversation"
      WHERE "spaceId" = ${spaceId}
        AND "knowledgeGapAt" IS NOT NULL
        AND "rawPurgedAt" IS NULL
        AND status <> 'SPAM_SUSPECTED'
        AND ("knowledgeGapHandledAt" IS NULL OR "knowledgeGapHandledAt" < "knowledgeGapAt")
      ORDER BY "createdAt" DESC, id DESC
      LIMIT ${GAP_PAGE_SIZE} OFFSET ${offset}`,
    countKnowledgeGaps(spaceId),
  ])
  if (!idRows.length) return { gaps: [], total }

  const ids = idRows.map((r) => r.id)
  const rows = await prisma.inquiryConversation.findMany({
    where: { id: { in: ids }, spaceId },
    select: {
      id: true,
      brandId: true,
      category: true,
      summary: true,
      createdAt: true,
      messages: {
        where: { direction: { in: ['INBOUND', 'OUTBOUND_DRAFT'] } },
        orderBy: { createdAt: 'desc' },
        select: { direction: true, aiMeta: true },
      },
    },
  })
  const byId = new Map(rows.map((r) => [r.id, r]))
  const gaps = ids.flatMap((id): KnowledgeGap[] => {
    const c = byId.get(id)
    if (!c) return []
    const intake = c.messages.some(
      (m) =>
        m.direction === 'INBOUND' &&
        asGapReason((m.aiMeta as { intakeReason?: unknown } | null)?.intakeReason)
    )
    // 사람이 웹에서 쓴 초안(source 'web')은 제외 — AI 초안의 필요 정보만 본다
    const draft = c.messages.find(
      (m) =>
        m.direction === 'OUTBOUND_DRAFT' &&
        (m.aiMeta as { source?: unknown } | null)?.source !== 'web'
    )
    return [
      {
        conversationId: c.id,
        brandId: c.brandId,
        category: c.category,
        summary: c.summary,
        createdAt: c.createdAt.toISOString(),
        reason: intake ? 'FAQ_UNANSWERED' : 'MISSING_INFO',
        missingInfo: draft ? missingInfoOf(draft.aiMeta) : [],
      },
    ]
  })
  return { gaps, total }
}
