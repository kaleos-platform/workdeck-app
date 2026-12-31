import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, assertRole, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { itemsContainingQuotes, loadPublicKnowledgeItems } from '@/lib/inquiry/knowledge'
import { isFaqIntake } from '@/lib/inquiry/knowledge-gaps'
import { runKnowledgeTest } from '@/lib/inquiry/knowledge-test'

type Ctx = { params: Promise<{ conversationId: string }> }

// 답 못한 질문을 지금 지식으로 테스트 — ADMIN 이상. 본문 없음(질문은 서버의 요약만 쓴다).
export async function POST(_req: NextRequest, { params }: Ctx) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied
  const spaceId = resolved.space.id
  const { conversationId } = await params

  const conversation = await prisma.inquiryConversation.findFirst({
    where: { id: conversationId, spaceId, rawPurgedAt: null, status: { not: 'SPAM_SUSPECTED' } },
    select: {
      summary: true,
      brandId: true,
      knowledgeGapAt: true,
      messages: { where: { direction: 'INBOUND' }, select: { aiMeta: true } },
    },
  })
  if (!conversation) return errorResponse('문의를 찾을 수 없어요', 404)
  const { summary, brandId, knowledgeGapAt } = conversation
  if (!knowledgeGapAt || !isFaqIntake(conversation.messages)) {
    return errorResponse('대화창에서 답하지 못한 질문만 테스트할 수 있어요', 400)
  }
  if (!summary) return errorResponse('요약이 없어 테스트할 수 없어요', 400)

  const items = await loadPublicKnowledgeItems(spaceId, brandId)
  const result = await runKnowledgeTest({
    spaceId,
    userId: resolved.user.id,
    question: summary,
    scopeBrandId: brandId,
    items,
    hasDraft: false,
  })
  if (result.kind !== 'answer') {
    const limited = result.kind === 'error' && result.code.startsWith('rate_limited')
    return NextResponse.json(result, { status: limited ? 429 : 200 })
  }

  // 근거 후보 — quote 를 많이 담은 순, 같으면 items 순서(공통 → 오래된 순) 유지
  const resolveItemIds = items
    .map((item) => ({
      id: item.id,
      n: result.quotes.filter((q) => itemsContainingQuotes([item], [q.text]).length).length,
    }))
    .filter((c) => c.n > 0)
    .sort((a, b) => b.n - a.n)
    .map((c) => c.id)
  return NextResponse.json({
    ...result,
    resolveItemIds,
    ...(resolveItemIds.length ? {} : { noResolve: true }),
    gapAt: knowledgeGapAt.toISOString(),
  })
}
