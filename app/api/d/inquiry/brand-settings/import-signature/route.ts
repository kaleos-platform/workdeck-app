import { z } from 'zod'
import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, assertRole, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { fetchGmailSignature } from '@/lib/inquiry/gmail-send'
import { htmlSignatureToText } from '@/lib/inquiry/reply-mail'

const bodySchema = z.object({ mailboxId: z.string().min(1).max(64) })

// Gmail 서명 불러오기 — ADMIN 이상. 저장하지 않고 평문만 돌려준다(화면이 서명 칸에 채우고 사용자가 저장해야 반영).
export async function POST(req: NextRequest) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID, { write: true })
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied

  const parsed = bodySchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return errorResponse('메일함을 선택해 주세요', 400)

  const mailbox = await prisma.inquiryMailbox.findFirst({
    where: { id: parsed.data.mailboxId, spaceId: resolved.space.id, status: 'ACTIVE' },
    select: {
      emailAddress: true,
      sendAsAddress: true,
      refreshTokenEnc: true,
      refreshTokenIv: true,
      issuedClientId: true,
    },
  })
  if (!mailbox) return errorResponse('연결된 메일함을 찾을 수 없습니다', 404)

  const r = await fetchGmailSignature(
    resolved.space.id,
    mailbox,
    mailbox.sendAsAddress ?? mailbox.emailAddress
  )
  if (r.status !== 'ok') {
    if (r.status === 'reconnect')
      return errorResponse('서명을 읽으려면 Gmail을 다시 연결해 주세요', 409)
    if (r.status === 'no_signature')
      return errorResponse('이 Gmail 주소에 설정된 서명이 없습니다', 404)
    return errorResponse('Gmail 서명을 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요', 502)
  }

  const text = htmlSignatureToText(r.html)
  if (!text) return errorResponse('이 Gmail 주소에 설정된 서명이 없습니다', 404)
  return NextResponse.json({ text })
}
