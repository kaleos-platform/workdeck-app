import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, assertRole, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { isSpaceBrand } from '@/lib/sc/brand-profile'
import { knowledgeItemInputSchema } from '@/lib/validations/inquiry'
import { knowledgeScopeLength } from '@/lib/inquiry/knowledge'
import { countKnowledgeGaps, countResolvedGaps } from '@/lib/inquiry/knowledge-gaps'
import {
  KNOWLEDGE_ITEM_SELECT,
  GAP_STALE_MESSAGE,
  GAP_STATE_SELECT,
  openGapAt,
  publicPiiIssue,
  serializeKnowledgeItem,
  writeKnowledge,
} from '@/lib/inquiry/knowledge-write'

const NEAR_LIMIT = 8000

// 응대 지식 항목 목록 — ADMIN 이상(내부 항목 포함). 필터는 화면에서(항목 ≤300).
export async function GET() {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied
  const spaceId = resolved.space.id

  const [rows, gapCount, resolvedCounts] = await Promise.all([
    prisma.inquiryKnowledgeItem.findMany({
      where: { spaceId },
      orderBy: { createdAt: 'asc' },
      select: KNOWLEDGE_ITEM_SELECT,
    }),
    countKnowledgeGaps(spaceId),
    countResolvedGaps(spaceId),
  ])
  const brandIds = [...new Set([null, ...rows.map((r) => r.brandId)])]
  const nearLimit = brandIds
    .map((brandId) => ({ brandId, length: knowledgeScopeLength(rows, brandId, 'PUBLIC') }))
    .filter((c) => c.length >= NEAR_LIMIT)
  const items = rows.map((r) => ({
    ...serializeKnowledgeItem(r),
    resolvedGapCount: resolvedCounts.get(r.id) ?? 0,
  }))
  return NextResponse.json({ items, gapCount, nearLimit })
}

export async function POST(req: NextRequest) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID, { write: true })
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied
  const spaceId = resolved.space.id

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return errorResponse('잘못된 요청 형식입니다', 400)
  }
  const parsed = knowledgeItemInputSchema.safeParse(body)
  if (!parsed.success) {
    return errorResponse('invalid input', 400, { errors: parsed.error.flatten() })
  }
  const { confirmContacts, sourceConversationId, deferGapResolve, gapAt, ...input } = parsed.data
  if (input.brandId && !(await isSpaceBrand(spaceId, input.brandId))) {
    return errorResponse('브랜드를 찾을 수 없습니다', 404)
  }
  if (input.visibility === 'PUBLIC') {
    const issue = publicPiiIssue(`${input.question}\n${input.answer}`)
    if (issue?.kind === 'RRN')
      return errorResponse('주민등록번호는 공개 항목에 쓸 수 없습니다', 400)
    if (issue?.kind === 'CONTACTS' && confirmContacts !== true) {
      return errorResponse('공개 항목에 연락처가 있습니다. 확인 후 다시 저장하세요', 422, {
        code: 'CONTACTS_CONFIRM',
        contacts: issue.contacts,
      })
    }
  }

  const result = await writeKnowledge(
    spaceId,
    () => ({ before: null, after: { id: '', ...input } }),
    async (tx) => {
      // 'not_found' 반환은 롤백하지 않는다 — 소유 확인은 어떤 쓰기보다 먼저
      const where = { id: sourceConversationId, spaceId }
      if (sourceConversationId && deferGapResolve) {
        const own = await tx.inquiryConversation.findFirst({ where, select: { id: true } })
        if (!own) return 'not_found' as const
      } else if (sourceConversationId) {
        // 항목을 만들기 전에 — 0건이면 아무것도 쓰지 않고 돌아간다
        const handled = await tx.inquiryConversation.updateMany({
          where: gapAt ? { ...where, knowledgeGapAt: new Date(gapAt) } : where,
          data: { knowledgeGapHandledAt: new Date(), knowledgeGapItemId: null },
        })
        if (!handled.count) {
          const own =
            gapAt && (await tx.inquiryConversation.findFirst({ where, select: GAP_STATE_SELECT }))
          return own ? { staleGapAt: openGapAt(own) } : ('not_found' as const)
        }
      }
      const item = await tx.inquiryKnowledgeItem.create({
        data: { spaceId, ...input, sourceConversationId, createdById: resolved.user.id },
        select: KNOWLEDGE_ITEM_SELECT,
      })
      if (sourceConversationId && !deferGapResolve && input.visibility === 'PUBLIC') {
        await tx.inquiryConversation.updateMany({ where, data: { knowledgeGapItemId: item.id } })
      }
      return item
    }
  )
  if (result.kind === 'not_found') return errorResponse('문의를 찾을 수 없습니다', 404)
  if (result.kind === 'item_limit') {
    return errorResponse('항목은 최대 300개까지 만들 수 있습니다', 409, { code: 'KNOWLEDGE_LIMIT' })
  }
  if (result.kind === 'total') {
    return errorResponse('합계 글자 수 상한을 넘습니다', 409, {
      code: 'KNOWLEDGE_TOTAL',
      brandId: result.brandId,
      visibility: result.visibility,
      length: result.length,
    })
  }
  if ('staleGapAt' in result.value) {
    return errorResponse(GAP_STALE_MESSAGE, 409, {
      code: 'GAP_STALE',
      gapAt: result.value.staleGapAt,
    })
  }
  return NextResponse.json({ item: serializeKnowledgeItem(result.value) }, { status: 201 })
}
