import { NextRequest, NextResponse } from 'next/server'
import { checkRateLimit } from '@/lib/hiring/applications'
import { publicRequestKey } from '@/lib/hiring/public-request'
import { verifyLeadToken } from '@/lib/marketing/lead-signup'
import { sendLeadInvite } from '@/lib/marketing/lead-invite-send'
import { notifyRegisteredApplicant } from '@/lib/marketing/lead-notify'
import { DECK_META } from '@/lib/deck-meta'

// 만료된 가입 링크(v2)의 주인이 새 링크를 메일로 받는다. 결과와 무관하게 항상 { ok: true } — 상태 오라클 방지.
// 메일은 서버가 조회한 리드 이메일로만 간다(요청에 주소 없음).
export async function POST(req: NextRequest) {
  if (!checkRateLimit(`lead-signup-resend:${publicRequestKey(req)}`)) {
    return NextResponse.json({ ok: false }, { status: 429 })
  }
  const body = (await req.json().catch(() => null)) as { token?: unknown } | null
  const token = typeof body?.token === 'string' ? body.token.slice(0, 400) : ''
  const verified = token ? await verifyLeadToken(token).catch(() => null) : null
  if (verified && verified.version === 2 && verified.expired) {
    // 폐기(revoked)된 링크도 expired 로 오므로 허용된다. 결과 종류만 남긴다(이메일·토큰 금지).
    const result = await sendLeadInvite({ leadId: verified.lead.id, message: '' }).catch(() => null)
    // 가입자에게는 가입 링크 대신 로그인 안내 메일을 보낸다(응답은 같게 — 차이는 메일에만).
    if (result?.kind === 'alreadyJoined') {
      const { deck, email } = verified.lead
      const deckName = DECK_META[deck as keyof typeof DECK_META]?.name ?? '워크덱'
      await notifyRegisteredApplicant(
        { deck, deckName, email: email.trim().toLowerCase() },
        { resend: true }
      ).catch(() => null)
    }
    console.info('[lead-signup-resend]', {
      leadId: verified.lead.id,
      result: result?.kind ?? 'error',
    })
  }
  return NextResponse.json({ ok: true })
}
