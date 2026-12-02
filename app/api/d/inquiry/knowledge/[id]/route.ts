import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, assertRole, errorResponse } from '@/lib/api-helpers'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { isSpaceBrand } from '@/lib/sc/brand-profile'
import { knowledgeItemUpdateSchema } from '@/lib/validations/inquiry'
import {
  KNOWLEDGE_ITEM_SELECT,
  publicPiiIssue,
  serializeKnowledgeItem,
  writeKnowledge,
  type KnowledgeWriteResult,
} from '@/lib/inquiry/knowledge-write'

type Ctx = { params: Promise<{ id: string }> }

function failure(result: Exclude<KnowledgeWriteResult<unknown>, { kind: 'ok' }>) {
  if (result.kind === 'total') {
    return errorResponse('합계 글자 수 상한을 넘습니다', 409, {
      code: 'KNOWLEDGE_TOTAL',
      brandId: result.brandId,
      visibility: result.visibility,
      length: result.length,
    })
  }
  return errorResponse('항목을 찾을 수 없습니다', 404)
}

// 항목 수정 — 질문·답변·구분·브랜드를 통째로 보낸다(sourceConversationId 는 바꾸지 않는다)
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID, { write: true })
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied
  const spaceId = resolved.space.id
  const { id } = await params

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return errorResponse('잘못된 요청 형식입니다', 400)
  }
  const parsed = knowledgeItemUpdateSchema.safeParse(body)
  if (!parsed.success) {
    return errorResponse('invalid input', 400, { errors: parsed.error.flatten() })
  }
  const { confirmContacts, ...input } = parsed.data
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
    (items) => {
      const before = items.find((i) => i.id === id)
      return before ? { before, after: { id, ...input } } : null
    },
    async (tx) => {
      const own = await tx.inquiryKnowledgeItem.updateMany({ where: { id, spaceId }, data: input })
      if (own.count === 0) return 'not_found' as const
      return tx.inquiryKnowledgeItem.findUniqueOrThrow({
        where: { id },
        select: KNOWLEDGE_ITEM_SELECT,
      })
    }
  )
  if (result.kind !== 'ok') return failure(result)
  return NextResponse.json({ item: serializeKnowledgeItem(result.value) })
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID, { write: true })
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied
  const spaceId = resolved.space.id
  const { id } = await params

  const result = await writeKnowledge(
    spaceId,
    (items) => {
      const before = items.find((i) => i.id === id)
      return before ? { before, after: null } : null
    },
    async (tx) => {
      const gone = await tx.inquiryKnowledgeItem.deleteMany({ where: { id, spaceId } })
      return gone.count === 0 ? ('not_found' as const) : { id }
    }
  )
  if (result.kind !== 'ok') return failure(result)
  return NextResponse.json({ ok: true })
}
