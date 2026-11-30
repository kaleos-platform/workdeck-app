import { after, NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, errorResponse } from '@/lib/api-helpers'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { releaseSpam } from '@/lib/inquiry/conversation-ops'
import { runTriageAfterSubmit } from '@/lib/inquiry/ai-triage'

export const maxDuration = 60

type Params = { params: Promise<{ id: string }> }

// 스팸 의심 해제 — MEMBER 이상
export async function POST(_req: NextRequest, { params }: Params) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID, { write: true })
  if ('error' in resolved) return resolved.error
  const { id } = await params
  const r = await releaseSpam(resolved.space.id, id)
  if (!r.ok) return errorResponse(r.message, r.status)
  after(() => runTriageAfterSubmit(id))
  return NextResponse.json({ ok: true })
}
