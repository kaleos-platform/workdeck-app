import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, assertRole, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { isSpaceBrand } from '@/lib/sc/brand-profile'
import { knowledgeTestSchema } from '@/lib/validations/inquiry'
import { assembleKnowledge, KNOWLEDGE_LIMITS } from '@/lib/inquiry/knowledge'
import {
  applyDraft,
  hasTemplatePlaceholder,
  DRAFT_ITEM_ID,
  KNOWLEDGE_ITEM_ORDER_BY,
} from '@/lib/inquiry/knowledge-draft'
import { publicPiiIssue } from '@/lib/inquiry/knowledge-write'
import { runKnowledgeTest } from '@/lib/inquiry/knowledge-test'

const MAX_BODY_BYTES = 32 * 1024

// 저장 전 답변 테스트 — ADMIN 이상. 덱 잠김은 위젯처럼 결과 사유로 돌려주므로 write 없이 연다.
export async function POST(req: NextRequest) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied
  const spaceId = resolved.space.id

  const tooLarge = () => errorResponse('요청이 너무 커요', 413)
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return tooLarge()
  const raw = await req.text()
  if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return tooLarge()
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return errorResponse('요청 형식이 잘못됐어요', 400)
  }
  const parsed = knowledgeTestSchema.safeParse(body)
  if (!parsed.success) {
    return errorResponse('invalid input', 400, { errors: parsed.error.flatten() })
  }
  const { draft, conversationId } = parsed.data

  // 내부 항목은 고객 대화창이 쓰지 않는다
  if (draft.visibility !== 'PUBLIC') return errorResponse('내부 항목은 테스트하지 않아요', 400)
  if (hasTemplatePlaceholder(draft.answer)) {
    return errorResponse('틀의 <…> 자리를 채운 뒤 테스트해 주세요', 400)
  }
  const issue = publicPiiIssue(`${draft.question}\n${draft.answer}`)
  if (issue?.kind === 'RRN') return errorResponse('주민등록번호는 공개 항목에 쓸 수 없어요', 400)
  for (const brandId of [draft.brandId, parsed.data.scopeBrandId]) {
    if (brandId && !(await isSpaceBrand(spaceId, brandId))) {
      return errorResponse('브랜드를 찾을 수 없어요', 404)
    }
  }

  let question = parsed.data.question!
  let scopeBrandId = parsed.data.scopeBrandId ?? null
  if (conversationId) {
    const conversation = await prisma.inquiryConversation.findFirst({
      where: { id: conversationId, spaceId },
      select: { summary: true, brandId: true },
    })
    if (!conversation) return errorResponse('문의를 찾을 수 없어요', 404)
    if (!conversation.summary) return errorResponse('요약이 없어 테스트할 수 없어요', 400)
    if (draft.brandId && draft.brandId !== conversation.brandId) {
      return errorResponse('이 문의의 고객은 이 브랜드 항목을 보지 않아요', 400)
    }
    question = conversation.summary
    scopeBrandId = conversation.brandId
  }

  const all = await prisma.inquiryKnowledgeItem.findMany({
    where: { spaceId },
    orderBy: KNOWLEDGE_ITEM_ORDER_BY,
    select: {
      id: true,
      brandId: true,
      visibility: true,
      question: true,
      answer: true,
      createdAt: true,
    },
  })
  if (draft.editingId && !all.some((i) => i.id === draft.editingId)) {
    return errorResponse('항목을 찾을 수 없어요', 404)
  }
  const scope = draft.brandId ?? scopeBrandId
  const items = applyDraft(all, draft, scope)!
  if (assembleKnowledge(items).length > KNOWLEDGE_LIMITS.publicTotal) {
    return errorResponse('공개 항목 글자 수 합계가 한도를 넘어요', 400, { code: 'KNOWLEDGE_TOTAL' })
  }

  const result = await runKnowledgeTest({
    spaceId,
    userId: resolved.user.id,
    question,
    scopeBrandId: scope,
    items,
    hasDraft: true,
    draftItemId: draft.editingId ?? DRAFT_ITEM_ID,
  })
  const limited = result.kind === 'error' && result.code.startsWith('rate_limited')
  return NextResponse.json(
    { ...result, ...(issue?.kind === 'CONTACTS' ? { contactNotice: true } : {}) },
    { status: limited ? 429 : 200 }
  )
}
