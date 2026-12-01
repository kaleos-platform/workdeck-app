import { NextRequest, NextResponse } from 'next/server'
import { resolveSpaceContext, assertRole, errorResponse } from '@/lib/api-helpers'
import { SPACE_CHANGED_MESSAGE } from '@/lib/billing/space-changed'
import { addDeck, cancelDeck, BillingError } from '@/lib/billing/subscription-service'

export const maxDuration = 90 // 일할 즉시결제 포함

async function resolveOwner() {
  const resolved = await resolveSpaceContext()
  if ('error' in resolved) return resolved
  const roleError = assertRole(resolved.role, 'OWNER')
  if (roleError) return { error: roleError }
  return resolved
}

function parseDeckAppId(body: unknown): string {
  const b = body as { deckAppId?: unknown } | null
  return typeof b?.deckAppId === 'string' ? b.deckAppId.trim() : ''
}

// POST /api/billing/subscription/decks — deck 중도 추가 (일할 즉시결제)
export async function POST(request: NextRequest) {
  const resolved = await resolveOwner()
  if ('error' in resolved) return resolved.error

  const body = await request.json().catch(() => null)
  const deckAppId = parseDeckAppId(body)
  if (!deckAppId) return errorResponse('deckAppId가 필요합니다', 400)
  // 화면이 열린 시점의 작업 공간과 다르면(쿠키가 중간에 바뀜) 다른 공간 결제를 막는다. 필드가 없으면 기존 동작.
  const expected = (body as { expectedSpaceId?: unknown }).expectedSpaceId
  if (typeof expected === 'string' && expected !== resolved.space.id) {
    return errorResponse(SPACE_CHANGED_MESSAGE, 409)
  }

  try {
    const result = await addDeck(resolved.space.id, deckAppId)
    return NextResponse.json(result)
  } catch (e) {
    if (e instanceof BillingError) return errorResponse(e.message, e.status)
    console.error('[billing] addDeck 실패', e)
    return errorResponse('업무 추가에 실패했습니다', 500)
  }
}

// DELETE /api/billing/subscription/decks — deck 해제 예약 (기간말까지 사용)
export async function DELETE(request: NextRequest) {
  const resolved = await resolveOwner()
  if ('error' in resolved) return resolved.error

  const body = (await request.json().catch(() => null)) as { expectedSpaceId?: unknown } | null
  const deckAppId = parseDeckAppId(body)
  if (!deckAppId) return errorResponse('deckAppId가 필요합니다', 400)
  // 화면의 작업 공간과 현재 공간(쿠키)이 다르면 다른 공간 업무를 해제하지 않는다. 필드가 없으면 기존 동작.
  if (typeof body?.expectedSpaceId === 'string' && body.expectedSpaceId !== resolved.space.id) {
    return errorResponse(SPACE_CHANGED_MESSAGE, 409)
  }

  try {
    const result = await cancelDeck(resolved.space.id, deckAppId)
    return NextResponse.json(result)
  } catch (e) {
    if (e instanceof BillingError) return errorResponse(e.message, e.status)
    console.error('[billing] cancelDeck 실패', e)
    return errorResponse('업무 해제에 실패했습니다', 500)
  }
}
