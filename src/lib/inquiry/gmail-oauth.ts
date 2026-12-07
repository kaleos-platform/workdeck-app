/**
 * 문의 관리 Gmail 연결 — OAuth 코어(install·callback 라우트가 공유).
 * google-marketing 패턴 재사용: state 서명·만료 + 일회용 nonce 쿠키 + state.userId = 현재 사용자 +
 * 콜백 시점 ADMIN·aal2 재확인. 토큰·응답 본문은 어디에도 기록하지 않는다.
 */
import { getUser } from '@/hooks/use-user'
import { prisma } from '@/lib/prisma'
import { requireAal2 } from '@/lib/auth/mfa'
import { requireSpaceAdmin } from '@/lib/agent/identity/space-admin'
import { encryptField } from '@/lib/crypto/field-crypto'
import {
  exchangeGoogleCode,
  googleAuthorizeUrl,
  oauthHttp,
} from '@/lib/agent/integrations/google-marketing'
import { oauthNonceMatches, verifyOAuthState } from '@/lib/integrations/oauth-state'
import { buildAppUrl } from '@/lib/domain'
import { gmailClientLockKey } from '@/lib/inquiry/gmail-config'
import { gmailClientForSpace } from '@/lib/inquiry/gmail-client'

export const GMAIL_STATE_PURPOSE = 'inquiry-gmail'
export const GMAIL_NONCE_COOKIE = 'inquiry_gmail_nonce'
export const GMAIL_COOKIE_PATH = '/api/d/inquiry/gmail'
export const GMAIL_CALLBACK_PATH = '/api/d/inquiry/gmail/callback'
export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send'
// settings.basic 은 발신 주소(send-as) 확인용 — 연결 성공 조건은 아니다(없으면 발신 주소 저장 때 재연결 안내)
export const GMAIL_SETTINGS_SCOPE = 'https://www.googleapis.com/auth/gmail.settings.basic'
const GMAIL_SCOPES = ['openid', 'email', GMAIL_SEND_SCOPE, GMAIL_SETTINGS_SCOPE]
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo'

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

  // 승인 도중 Space 클라이언트가 바뀌었으면 거부(저장 직전에 락 안에서 한 번 더 확인한다)
  const client = await gmailClientForSpace(state.spaceId)
  if (!client) return fail('error')
  if (client.clientId !== state.clientId) return fail('expired')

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
  const address = email // 클로저 안에서도 좁혀진 타입 유지

  const enc = encryptField('space-secret', tokens.refreshToken)
  // 외부 요청이 끝난 뒤 Space 락 안에서 클라이언트를 다시 확인하고 저장한다 —
  // 그 사이 클라이언트가 교체됐으면 옛 클라이언트의 토큰을 저장하지 않는다.
  // 재연결은 같은 행 갱신 — 상태 ACTIVE·lastError 초기화
  const saved = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${gmailClientLockKey(state.spaceId)}))`
    const current = await gmailClientForSpace(state.spaceId, tx)
    if (!current || current.clientId !== state.clientId) return false
    await tx.inquiryMailbox.upsert({
      where: { spaceId_emailAddress: { spaceId: state.spaceId, emailAddress: address } },
      create: {
        spaceId: state.spaceId,
        emailAddress: address,
        refreshTokenEnc: enc.encrypted,
        refreshTokenIv: enc.iv,
        issuedClientId: state.clientId,
        connectedByUserId: auth.userId,
      },
      update: {
        refreshTokenEnc: enc.encrypted,
        refreshTokenIv: enc.iv,
        issuedClientId: state.clientId,
        connectedByUserId: auth.userId,
        status: 'ACTIVE',
        lastError: null,
      },
    })
    return true
  })
  if (!saved) return fail('expired')
  return fail('connected')
}
