import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, errorResponse } from '@/lib/api-helpers'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { resolveWithoutReply } from '@/lib/inquiry/conversation-ops'
import { resolveConversationSchema } from '@/lib/validations/inquiry'

type Params = { params: Promise<{ id: string }> }

// 답장 없이 완료 — MEMBER 이상
export async function POST(req: NextRequest, { params }: Params) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID, { write: true })
  if ('error' in resolved) return resolved.error
  const { id } = await params
  const parsed = resolveConversationSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return errorResponse('처리 메모를 1~200자로 입력해 주세요', 400)
  const r = await resolveWithoutReply(resolved.space.id, id, resolved.user.id, parsed.data.note)
  if (!r.ok) return errorResponse(r.message, r.status)
  return NextResponse.json({ ok: true })
}
