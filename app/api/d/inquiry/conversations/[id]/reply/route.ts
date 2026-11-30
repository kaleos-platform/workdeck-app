import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, errorResponse } from '@/lib/api-helpers'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { sendWebReply } from '@/lib/inquiry/conversation-ops'
import { webReplySchema } from '@/lib/validations/inquiry'

type Params = { params: Promise<{ id: string }> }

// 웹 수정 발송 — MEMBER 이상. 본문 전문을 작성한 사용자가 곧바로 승인까지 한다(webReviewed).
export async function POST(req: NextRequest, { params }: Params) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID, { write: true })
  if ('error' in resolved) return resolved.error
  const { id } = await params
  const parsed = webReplySchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return errorResponse('답장 본문을 1~10,000자로 입력해 주세요', 400)
  try {
    const r = await sendWebReply(resolved.space.id, id, resolved.user.id, parsed.data.body)
    if (!r.ok) return errorResponse(r.message, r.status)
    return NextResponse.json({ outcome: r.outcome, message: r.message })
  } catch (err) {
    console.error('[inquiry] web reply failed', {
      name: err instanceof Error ? err.name : typeof err,
    })
    return errorResponse('답장을 보내지 못했습니다. 잠시 후 다시 시도해 주세요', 500)
  }
}
