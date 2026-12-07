import { NextResponse } from 'next/server'
import { assertRole, resolveDeckContext } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'

// 연결된 발신 메일함 목록 — ADMIN 이상. 토큰은 응답에 싣지 않는다.
export async function GET() {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied

  const mailboxes = await prisma.inquiryMailbox.findMany({
    where: { spaceId: resolved.space.id },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      emailAddress: true,
      sendAsAddress: true,
      status: true,
      lastError: true,
      updatedAt: true,
    },
  })
  return NextResponse.json({ mailboxes })
}
