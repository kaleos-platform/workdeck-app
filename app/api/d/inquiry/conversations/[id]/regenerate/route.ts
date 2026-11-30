import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, errorResponse } from '@/lib/api-helpers'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { regenerateDraft } from '@/lib/inquiry/ai-triage'
import { ToolUserError } from '@/lib/agent/tools/errors'

export const maxDuration = 60

type Params = { params: Promise<{ id: string }> }

// 초안 다시 만들기 — MEMBER 이상
export async function POST(_req: NextRequest, { params }: Params) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID, { write: true })
  if ('error' in resolved) return resolved.error
  const { id } = await params
  try {
    await regenerateDraft(resolved.space.id, id, resolved.user.id)
  } catch (err) {
    // 사람이 읽을 수 있는 도메인 오류만 그대로, 그 밖은 일반 문구(원문은 본문이 섞일 수 있어 남기지 않는다)
    if (err instanceof ToolUserError) return errorResponse(err.message, 409)
    console.error('[inquiry] regenerate failed', {
      name: err instanceof Error ? err.name : typeof err,
    })
    return errorResponse('초안을 다시 만들지 못했습니다. 잠시 후 다시 시도해 주세요', 500)
  }
  return NextResponse.json({ ok: true })
}
