import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, assertRole, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { knowledgeGapHandledSchema } from '@/lib/validations/inquiry'
import { loadPublicKnowledgeItems } from '@/lib/inquiry/knowledge'
import { knowledgeSnapshotHash } from '@/lib/inquiry/knowledge-draft'
import {
  GAP_STALE_MESSAGE,
  GAP_STATE_SELECT,
  knowledgeLockKey,
  openGapAt,
} from '@/lib/inquiry/knowledge-write'

type Ctx = { params: Promise<{ conversationId: string }> }

const stale = () => errorResponse('테스트 뒤에 내용이 바뀌었어요. 다시 테스트해 주세요', 409)

/**
 * 「기존 항목으로 해결됨」 — 테스트 때의 판정 입력(요약·브랜드·공개 항목)과 gap 이 그대로일 때만.
 * 지식 쓰기와 같은 공간 잠금이라 검사와 갱신 사이에 항목이 바뀌지 않는다. AI 는 다시 부르지 않는다.
 */
function resolveWithItem(
  spaceId: string,
  conversationId: string,
  itemId: string,
  gapAt: string,
  snapshotHash: string
) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${knowledgeLockKey(spaceId)}))`
      const conversation = await tx.inquiryConversation.findFirst({
        where: { id: conversationId, spaceId },
        select: { summary: true, brandId: true },
      })
      if (!conversation) return errorResponse('문의를 찾을 수 없어요', 404)
      const { summary, brandId } = conversation
      const items = await loadPublicKnowledgeItems(spaceId, brandId, tx)
      if (!summary || knowledgeSnapshotHash(summary, brandId, items) !== snapshotHash)
        return stale()
      if (!items.some((i) => i.id === itemId)) {
        const other = await tx.inquiryKnowledgeItem.findMany({
          where: { id: itemId, spaceId },
          select: { id: true },
        })
        return other.length
          ? errorResponse('이 문의의 고객이 보는 공개 항목이 아니에요', 400)
          : errorResponse('항목을 찾을 수 없어요', 404)
      }
      const res = await tx.inquiryConversation.updateMany({
        // 요약·브랜드는 잠금 밖에서 바뀔 수 있어 같은 값일 때만 처리한다
        where: { id: conversationId, spaceId, knowledgeGapAt: new Date(gapAt), summary, brandId },
        data: { knowledgeGapHandledAt: new Date(), knowledgeGapItemId: itemId },
      })
      if (res.count === 0) return stale()
      return NextResponse.json({ ok: true })
    },
    { timeout: 15_000, maxWait: 10_000 }
  )
}

// 답 못한 질문 해결(itemId) / 무시(handled: true) / 되돌리기(handled: false) — ADMIN 이상
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID, { write: true })
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied
  const { conversationId } = await params

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return errorResponse('요청 형식이 잘못됐어요', 400)
  }
  const parsed = knowledgeGapHandledSchema.safeParse(body)
  if (!parsed.success) return errorResponse('invalid input', 400)

  const spaceId = resolved.space.id
  const { handled, itemId, gapAt, snapshotHash } = parsed.data
  if (handled && itemId)
    return resolveWithItem(spaceId, conversationId, itemId, gapAt!, snapshotHash!)

  // 무시·항목 없는 해결은 화면이 본 gap 그대로일 때만. 되돌리기는 조건 없음
  const guard = handled && gapAt ? { knowledgeGapAt: new Date(gapAt) } : {}
  const res = await prisma.inquiryConversation.updateMany({
    where: { id: conversationId, spaceId, ...guard },
    data: { knowledgeGapHandledAt: handled ? new Date() : null, knowledgeGapItemId: null },
  })
  if (res.count === 0) {
    const own =
      handled &&
      gapAt &&
      (await prisma.inquiryConversation.findFirst({
        where: { id: conversationId, spaceId },
        select: GAP_STATE_SELECT,
      }))
    return own
      ? errorResponse(GAP_STALE_MESSAGE, 409, { code: 'GAP_STALE', gapAt: openGapAt(own) })
      : errorResponse('문의를 찾을 수 없어요', 404)
  }
  return NextResponse.json({ ok: true })
}
