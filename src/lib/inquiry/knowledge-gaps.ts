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
  /** knowledgeGapAt — 처리할 때 그 사이 새 질문이 들어왔는지 확인하는 값 */
  gapAt: string
  reason: 'FAQ_UNANSWERED' | 'MISSING_INFO'
  missingInfo: string[]
}

/** 대화창 FAQ 에서 답하지 못해 접수된 문의인가(INBOUND 메시지의 접수 사유) */
export const isFaqIntake = (inbound: { aiMeta: unknown }[]) =>
  inbound.some((m) => asGapReason((m.aiMeta as { intakeReason?: unknown } | null)?.intakeReason))

// 항목별 「해결한 질문」 수 — 처리 뒤 다시 생긴 gap·되돌린 건은 빼야 해서 두 컬럼 비교 raw SQL
export async function countResolvedGaps(spaceId: string): Promise<Map<string, number>> {
  const rows = await prisma.$queryRaw<{ id: string; n: number }[]>`
    SELECT "knowledgeGapItemId" AS id, count(*)::int AS n FROM "InquiryConversation"
    WHERE "spaceId" = ${spaceId}
      AND "knowledgeGapItemId" IS NOT NULL
      AND "knowledgeGapHandledAt" IS NOT NULL
      AND "knowledgeGapHandledAt" >= "knowledgeGapAt"
    GROUP BY "knowledgeGapItemId"`
  return new Map(rows.map((r) => [r.id, r.n]))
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
      knowledgeGapAt: true,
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
    const intake = isFaqIntake(c.messages.filter((m) => m.direction === 'INBOUND'))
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
        gapAt: c.knowledgeGapAt!.toISOString(),
        reason: intake ? 'FAQ_UNANSWERED' : 'MISSING_INFO',
        missingInfo: draft ? missingInfoOf(draft.aiMeta) : [],
      },
    ]
  })
  return { gaps, total }
}
