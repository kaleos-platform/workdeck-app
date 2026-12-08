/**
 * GET /api/d/inquiry/gmail/callback
 * Google 동의 후 돌아오는 콜백 — 검증·저장은 completeGmailConnect(코어).
 * 결과: /settings/integrations?open=gmail&gmail=<connected|denied|error|scope_missing|mfa_required|forbidden|expired>
 * 토큰·응답 본문은 기록하지 않는다. nonce 쿠키는 결과와 상관없이 지운다(재사용 차단).
 */
import { NextRequest, NextResponse } from 'next/server'
import { buildAppUrl } from '@/lib/domain'
import { SETTINGS_INTEGRATIONS_PATH } from '@/lib/deck-routes'
import {
  GMAIL_COOKIE_PATH,
  GMAIL_NONCE_COOKIE,
  completeGmailConnect,
  type GmailOutcome,
} from '@/lib/inquiry/gmail-oauth'

export const runtime = 'nodejs'

function done(outcome: GmailOutcome): NextResponse {
  const q = new URLSearchParams({ open: 'gmail', gmail: outcome })
  const res = NextResponse.redirect(buildAppUrl(`${SETTINGS_INTEGRATIONS_PATH}?${q.toString()}`))
  res.cookies.set(GMAIL_NONCE_COOKIE, '', { path: GMAIL_COOKIE_PATH, maxAge: 0 })
  return res
}

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url)
    const { outcome } = await completeGmailConnect({
      stateParam: url.searchParams.get('state'),
      nonceCookie: req.cookies.get(GMAIL_NONCE_COOKIE)?.value,
      code: url.searchParams.get('code'),
      errorParam: url.searchParams.get('error'),
    })
    return done(outcome)
  } catch {
    return done('error') // 예상 밖 예외에도 쿠키를 지우고 결과 화면으로(원문 500 노출 금지)
  }
}
