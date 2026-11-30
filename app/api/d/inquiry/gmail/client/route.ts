/**
 * PUT /api/d/inquiry/gmail/client
 * 고객 Google OAuth 클라이언트(Client ID·Secret) 저장 — Origin = 앱 도메인, ADMIN, MFA aal2, 구독 쓰기 가드.
 * secret 은 요청 본문으로만 받고 응답·로그에 싣지 않는다. 생략은 clientId 가 같을 때만.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { assertRole, errorResponse, resolveDeckContext } from '@/lib/api-helpers'
import { requireAal2 } from '@/lib/auth/mfa'
import { getAppOrigin } from '@/lib/domain'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { saveGmailClient } from '@/lib/inquiry/gmail-client'

export const runtime = 'nodejs'

const bodySchema = z.object({
  clientId: z.string().trim().min(1).max(200),
  clientSecret: z.string().trim().max(200).optional(),
})

const MESSAGES = {
  invalid_client_id: 'Client ID 형식이 올바르지 않습니다 (…apps.googleusercontent.com)',
  invalid_secret: 'Client secret 은 10~200자로 입력해 주세요',
  secret_required: 'Client secret 을 입력해 주세요',
} as const

export async function PUT(req: NextRequest) {
  if (req.headers.get('origin') !== getAppOrigin()) {
    return errorResponse('잘못된 요청입니다', 403)
  }
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID, { write: true })
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied
  const mfaError = await requireAal2()
  if (mfaError) return mfaError

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return errorResponse('잘못된 요청 형식입니다', 400)
  }
  const parsed = bodySchema.safeParse(body)
  if (!parsed.success) return errorResponse('Client ID 를 입력해 주세요', 400)

  let result: Awaited<ReturnType<typeof saveGmailClient>>
  try {
    result = await saveGmailClient(resolved.space.id, {
      clientId: parsed.data.clientId,
      clientSecret: parsed.data.clientSecret || undefined,
    })
  } catch {
    // 오류 원문(암호문 포함 가능)을 응답·로그에 싣지 않는다
    return errorResponse('Google 연동 정보를 저장하지 못했습니다. 잠시 후 다시 시도해 주세요', 500)
  }
  if (!result.ok) return errorResponse(MESSAGES[result.reason], 400)
  return NextResponse.json({
    gmailClient: { clientId: parsed.data.clientId, hasSecret: true },
    reauthMailboxes: result.reauthMailboxes,
  })
}
