import { NextRequest, NextResponse } from 'next/server'
import { assertRole, errorResponse, resolveDeckContext } from '@/lib/api-helpers'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { recoverUnknownSend } from '@/lib/inquiry/conversation-ops'
import { sendRecoverySchema } from '@/lib/validations/inquiry'

type Params = { params: Promise<{ id: string }> }

// 결과 불명 발송 복구(발송됨 표시 / 다시 보내기 허용) — OWNER·ADMIN
export async function POST(req: NextRequest, { params }: Params) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID, { write: true })
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied
  const { id } = await params
  const parsed = sendRecoverySchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return errorResponse('잘못된 요청입니다', 400)
  const r = await recoverUnknownSend(resolved.space.id, id, resolved.user.id, parsed.data)
  if (!r.ok) return errorResponse(r.message, r.status)
  return NextResponse.json({ ok: true })
}
