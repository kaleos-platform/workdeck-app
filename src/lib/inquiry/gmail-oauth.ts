/**
 * 문의 관리 Gmail 연결 — OAuth 코어(install·callback 라우트가 공유).
 * google-marketing 패턴 재사용: state 서명·만료 + 일회용 nonce 쿠키 + state.userId = 현재 사용자 +
 * 콜백 시점 ADMIN·aal2 재확인. 토큰·응답 본문은 어디에도 기록하지 않는다.
 */
import { getUser } from '@/hooks/use-user'
import { prisma } from '@/lib/prisma'
import { requireAal2 } from '@/lib/auth/mfa'
import { requireSpaceAdmin } from '@/lib/agent/identity/space-admin'
import { encryptPii } from '@/lib/del/encryption'
import {
  exchangeGoogleCode,
  googleAuthorizeUrl,
  oauthHttp,
} from '@/lib/agent/integrations/google-marketing'
import { oauthNonceMatches, verifyOAuthState } from '@/lib/integrations/oauth-state'
import { buildAppUrl } from '@/lib/domain'
import { gmailClientFromEnv } from '@/lib/inquiry/gmail-config'

export const GMAIL_STATE_PURPOSE = 'inquiry-gmail'
export const GMAIL_NONCE_COOKIE = 'inquiry_gmail_nonce'
export const GMAIL_COOKIE_PATH = '/api/d/inquiry/gmail'
export const GMAIL_CALLBACK_PATH = '/api/d/inquiry/gmail/callback'
export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send'
const GMAIL_SCOPES = ['openid', 'email', GMAIL_SEND_SCOPE]
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo'
export const GMAIL_REVOKE_URL = 'https://oauth2.googleapis.com/revoke'

export type GmailOutcome =
  | 'connected'
  | 'denied'
  | 'error'
  | 'scope_missing'
  | 'mfa_required'
  | 'forbidden'
  | 'expired'

export const gmailAuthorizeUrl = (clientId: string, state: string) =>
  googleAuthorizeUrl(clientId, GMAIL_SCOPES, state, buildAppUrl(GMAIL_CALLBACK_PATH), {
    includeGrantedScopes: false,
  })

/** userinfo 로 연결 주소 확인 — 검증된 이메일만 돌려준다 */
async function verifiedEmail(accessToken: string): Promise<string | null> {
  const res = await oauthHttp('주소 확인', USERINFO_URL, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!res.ok) return null
  const b = (await res.json().catch(() => null)) as {
    email?: unknown
    email_verified?: unknown
  } | null
  const verified = b?.email_verified === true || b?.email_verified === 'true'
  return verified && typeof b?.email === 'string' && b.email.includes('@')
    ? b.email.trim().toLowerCase()
    : null
}

/**
 * 콜백 처리 — 결과 코드만 돌려준다(spaceId 는 서명 검증된 state 값일 때만).
 * 라우트는 결과와 상관없이 nonce 쿠키를 지운다.
 */
export async function completeGmailConnect(input: {
  stateParam: string | null
  nonceCookie: string | undefined
  code: string | null
  errorParam: string | null
}): Promise<{ outcome: GmailOutcome; spaceId?: string }> {
  const state = input.stateParam ? verifyOAuthState(GMAIL_STATE_PURPOSE, input.stateParam) : null
  if (!state) return { outcome: 'expired' } // 서명이 무효 — spaceId 를 믿을 수 없다
  const fail = (outcome: GmailOutcome) => ({ outcome, spaceId: state.spaceId })

  const user = await getUser()
  if (!user || user.id !== state.userId) return fail('forbidden')
  if (!oauthNonceMatches(state, input.nonceCookie)) return fail('expired')
  const auth = await requireSpaceAdmin(state.spaceId)
  if ('error' in auth) return fail('forbidden')
  if (await requireAal2()) return fail('mfa_required')

  if (input.errorParam) return fail('denied')
  if (!input.code) return fail('error')

  // 승인 도중 env 클라이언트가 바뀌었으면 거부
  const client = gmailClientFromEnv()
  if (!client || client.clientId !== state.clientId) return fail('error')

  let tokens
  try {
    tokens = await exchangeGoogleCode(
      client.clientId,
      client.clientSecret,
      input.code,
      buildAppUrl(GMAIL_CALLBACK_PATH)
    )
  } catch {
    return fail('error')
  }
  if (!tokens.refreshToken) return fail('error') // prompt=consent 로 막지만 방어
  if (!tokens.scopes.includes(GMAIL_SEND_SCOPE)) return fail('scope_missing')

  let email: string | null
  try {
    email = await verifiedEmail(tokens.accessToken)
  } catch {
    return fail('error')
  }
  if (!email) return fail('error')

  const enc = encryptPii(tokens.refreshToken)
  // 재연결은 같은 행 갱신 — 상태 ACTIVE·lastError 초기화
  await prisma.inquiryMailbox.upsert({
    where: { spaceId_emailAddress: { spaceId: state.spaceId, emailAddress: email } },
    create: {
      spaceId: state.spaceId,
      emailAddress: email,
      refreshTokenEnc: enc.encrypted,
      refreshTokenIv: enc.iv,
      connectedByUserId: auth.userId,
    },
    update: {
      refreshTokenEnc: enc.encrypted,
      refreshTokenIv: enc.iv,
      connectedByUserId: auth.userId,
      status: 'ACTIVE',
      lastError: null,
    },
  })
  return fail('connected')
}

/** 삭제 뒤 Google 토큰 폐기 — 시도만 하고 실패해도 무시한다 */
export async function revokeGoogleToken(refreshToken: string): Promise<void> {
  try {
    await oauthHttp('토큰 폐기', GMAIL_REVOKE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: refreshToken }),
    })
  } catch {
    // 시도만
  }
}
