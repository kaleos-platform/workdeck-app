import { NextRequest, NextResponse } from 'next/server'
import { verifyResendWebhook } from '@/lib/email/resend-webhook'
import { ingestResendEvent } from '@/lib/inquiry/workdeck-events'

// Resend 웹훅 — 문의 답장(워크덱 기본 발송)의 전달·반송·스팸 신고. 인증은 Svix 서명으로만 한다(세션 없음).
// 서명 실패 401, 비밀값 없음 503, 저장·반영 실패는 500 을 돌려 Resend 가 다시 보내게 한다.
export async function POST(req: NextRequest) {
  const secret = process.env.RESEND_WEBHOOK_SECRET
  if (!secret) return NextResponse.json({ error: 'webhook not configured' }, { status: 503 })

  const body = await req.text()
  const svixId = req.headers.get('svix-id')
  const ok = verifyResendWebhook({
    secret,
    id: svixId,
    timestamp: req.headers.get('svix-timestamp'),
    signature: req.headers.get('svix-signature'),
    body,
  })
  if (!ok || !svixId) return NextResponse.json({ error: 'invalid signature' }, { status: 401 })

  let payload: {
    type?: unknown
    created_at?: unknown
    data?: { email_id?: unknown; tags?: unknown; bounce?: { type?: unknown } }
  }
  try {
    payload = JSON.parse(body)
  } catch {
    return NextResponse.json({ error: 'invalid body' }, { status: 400 })
  }
  const emailId = payload.data?.email_id
  if (typeof payload.type !== 'string' || typeof emailId !== 'string' || !emailId)
    return NextResponse.json({ ok: true, result: 'ignored' })
  // 문서상 { name: value } 객체 — 배열([{name,value}])로 와도 같은 모양으로 맞춘다
  const rawTags = payload.data?.tags
  const tags: Record<string, string> | null = Array.isArray(rawTags)
    ? Object.fromEntries(
        rawTags
          .filter((t): t is { name: string; value: string } => typeof t?.name === 'string')
          .map((t) => [t.name, String(t.value)])
      )
    : rawTags && typeof rawTags === 'object'
      ? (rawTags as Record<string, string>)
      : null
  const at = new Date(typeof payload.created_at === 'string' ? payload.created_at : Date.now())

  try {
    const result = await ingestResendEvent({
      svixId,
      type: payload.type,
      emailId,
      occurredAt: Number.isNaN(at.getTime()) ? new Date() : at,
      tags,
      bounceType: typeof payload.data?.bounce?.type === 'string' ? payload.data.bounce.type : null,
    })
    return NextResponse.json({ ok: true, result })
  } catch (err) {
    console.error('[resend-webhook] 처리 실패', {
      name: err instanceof Error ? err.name : typeof err,
    })
    return NextResponse.json({ error: 'processing failed' }, { status: 500 })
  }
}
