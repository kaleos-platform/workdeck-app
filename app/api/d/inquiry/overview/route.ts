import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { resolveDeckContext, errorResponse } from '@/lib/api-helpers'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { getInquiryOverview } from '@/lib/inquiry/overview'
import { hasRole } from '@/lib/auth/roles'

const querySchema = z.object({ brandId: z.string().max(64).optional() })

// 문의 현황 — MEMBER 이상. 다른 Space 의 brandId 는 spaceId 조건 때문에 0건으로 끝난다.
export async function GET(req: NextRequest) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in resolved) return resolved.error
  const parsed = querySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams))
  if (!parsed.success) return errorResponse('invalid query', 400)
  const overview = await getInquiryOverview(
    resolved.space.id,
    parsed.data.brandId ?? null,
    new Date(),
    { includeKnowledgeGaps: hasRole(resolved.role, 'ADMIN') }
  )
  return NextResponse.json(overview)
}
