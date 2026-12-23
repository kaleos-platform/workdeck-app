import { NextRequest, NextResponse } from 'next/server'
import { resolveSpaceContext } from '@/lib/api-helpers'
import { sanitizeRedirectPath } from '@/lib/auth-redirect'
import { cardFailMessage, logCardFail } from '@/lib/billing/card-fail-message'
import { SETTINGS_PAYMENTS_PATH } from '@/lib/deck-routes'

// GET /api/billing/toss/fail — 토스 카드등록 failUrl.
// 쿼리: code, message (토스), returnTo (우리가 붙인 복귀 경로).
// 실패를 서버 로그에 남기고, 돌아갈 화면에 사용자용 안내를 ?error= 로 넘긴다.
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const code = params.get('code')
  const message = params.get('message')

  // 외부 URL 이 들어오면 오픈 리다이렉트가 되므로 내부 경로만 허용한다.
  const returnTo = sanitizeRedirectPath(params.get('returnTo')) ?? SETTINGS_PAYMENTS_PATH
  const target = new URL(returnTo, request.url)

  // 세션이 없어도 안내는 돌려보낸다 (돌아간 화면이 로그인 처리)
  const resolved = await resolveSpaceContext().catch(() => null)
  const spaceId = resolved && !('error' in resolved) ? resolved.space.id : null
  logCardFail('failUrl', spaceId, code, message)

  target.searchParams.set('error', cardFailMessage(code, message))
  return NextResponse.redirect(target)
}
