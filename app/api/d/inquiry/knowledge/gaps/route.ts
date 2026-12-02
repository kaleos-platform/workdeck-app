import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, assertRole } from '@/lib/api-helpers'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { listKnowledgeGaps } from '@/lib/inquiry/knowledge-gaps'

// 답 못한 질문 목록(50개씩) — ADMIN 이상
export async function GET(req: NextRequest) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied

  const page = Number.parseInt(req.nextUrl.searchParams.get('page') ?? '1', 10)
  return NextResponse.json(
    await listKnowledgeGaps(
      resolved.space.id,
      Number.isFinite(page) && page > 0 ? Math.min(page, 1000) : 1
    )
  )
}
