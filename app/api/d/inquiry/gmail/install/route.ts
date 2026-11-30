/**
 * POST /api/d/inquiry/gmail/install
 * 설정 화면이 fetchWithMfa 로 호출한다(Origin 이 앱 도메인과 같아야 함). ADMIN + MFA aal2.
 * 일회용 nonce 쿠키를 붙이고 Google 동의 주소를 { url } 로 돌려준다 — 이동은 화면이 한다.
 */
import { NextRequest, NextResponse } from 'next/server'
import { assertRole, errorResponse, resolveDeckContext } from '@/lib/api-helpers'
import { requireAal2 } from '@/lib/auth/mfa'
import { OAUTH_STATE_TTL_SEC, createOAuthState } from '@/lib/integrations/oauth-state'
import { getAppOrigin } from '@/lib/domain'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { gmailClientForSpace } from '@/lib/inquiry/gmail-client'
import {
  GMAIL_COOKIE_PATH,
  GMAIL_NONCE_COOKIE,
  GMAIL_STATE_PURPOSE,
  gmailAuthorizeUrl,
} from '@/lib/inquiry/gmail-oauth'

export const runtime = 'nodejs'

export async function POST(req: NextRequest) {
  if (req.headers.get('origin') !== getAppOrigin()) {
    return errorResponse('잘못된 요청입니다', 403)
  }
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID, { write: true })
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied
  const mfaError = await requireAal2()
  if (mfaError) return mfaError

  const client = await gmailClientForSpace(resolved.space.id)
  if (!client) return errorResponse('Google 연동 정보(Client ID·Secret)를 먼저 저장해 주세요', 409)

  const created = createOAuthState(GMAIL_STATE_PURPOSE, {
    spaceId: resolved.space.id,
    userId: resolved.user.id,
    clientId: client.clientId,
  })
  if (!created) return errorResponse('Gmail 연동이 설정되지 않았습니다', 503)

  const res = NextResponse.json({ url: gmailAuthorizeUrl(client.clientId, created.state) })
  res.cookies.set(GMAIL_NONCE_COOKIE, created.nonce, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: GMAIL_COOKIE_PATH,
    maxAge: OAUTH_STATE_TTL_SEC,
  })
  return res
}
