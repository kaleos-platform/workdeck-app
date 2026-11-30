import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, errorResponse } from '@/lib/api-helpers'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { reopenConversation } from '@/lib/inquiry/conversation-ops'

type Params = { params: Promise<{ id: string }> }

// 다시 열기 — MEMBER 이상
export async function POST(_req: NextRequest, { params }: Params) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID, { write: true })
  if ('error' in resolved) return resolved.error
  const { id } = await params
  const r = await reopenConversation(resolved.space.id, id, resolved.user.id)
  if (!r.ok) return errorResponse(r.message, r.status)
  return NextResponse.json({ ok: true })
}
