import { NextRequest, NextResponse } from 'next/server'
import { resolveSpaceContext, assertRole, errorResponse } from '@/lib/api-helpers'
import { SPACE_CHANGED_MESSAGE } from '@/lib/billing/space-changed'
import { startSubscription, BillingError } from '@/lib/billing/subscription-service'

export const maxDuration = 90 // 토스 승인 최대 60초 + 여유

// POST /api/billing/subscription/start — deck 선택 구독 시작 (OWNER 전용)
export async function POST(request: NextRequest) {
  const resolved = await resolveSpaceContext()
  if ('error' in resolved) return resolved.error
  const roleError = assertRole(resolved.role, 'OWNER')
  if (roleError) return roleError

  const body = (await request.json().catch(() => null)) as {
    deckIds?: unknown
    expectedSpaceId?: unknown
  } | null
  // 화면이 열린 시점의 작업 공간과 다르면(쿠키가 중간에 바뀜) 다른 공간 결제를 막는다. 필드가 없으면 기존 동작.
  if (typeof body?.expectedSpaceId === 'string' && body.expectedSpaceId !== resolved.space.id) {
    return errorResponse(SPACE_CHANGED_MESSAGE, 409)
  }
  const deckIds = Array.isArray(body?.deckIds)
    ? body.deckIds.filter((d): d is string => typeof d === 'string')
    : []
  if (deckIds.length === 0) return errorResponse('구독할 업무를 선택하세요', 400)

  try {
    const result = await startSubscription(resolved.space.id, deckIds)
    return NextResponse.json(result)
  } catch (e) {
    if (e instanceof BillingError) return errorResponse(e.message, e.status)
    console.error('[billing] startSubscription 실패', e)
    return errorResponse('구독 시작에 실패했습니다', 500)
  }
}
