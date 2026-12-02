import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, assertRole, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { knowledgeGapHandledSchema } from '@/lib/validations/inquiry'

type Ctx = { params: Promise<{ conversationId: string }> }

// 답 못한 질문 무시(handled: true) / 되돌리기(handled: false) — ADMIN 이상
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
    return errorResponse('잘못된 요청 형식입니다', 400)
  }
  const parsed = knowledgeGapHandledSchema.safeParse(body)
  if (!parsed.success) return errorResponse('invalid input', 400)

  const res = await prisma.inquiryConversation.updateMany({
    where: { id: conversationId, spaceId: resolved.space.id },
    data: { knowledgeGapHandledAt: parsed.data.handled ? new Date() : null },
  })
  if (res.count === 0) return errorResponse('문의를 찾을 수 없습니다', 404)
  return NextResponse.json({ ok: true })
}
