import { NextRequest, NextResponse } from 'next/server'
import { assertRole, errorResponse, resolveDeckContext } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { decryptPii } from '@/lib/del/encryption'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { mailboxLockKey } from '@/lib/inquiry/gmail-config'
import { revokeGoogleToken } from '@/lib/inquiry/gmail-oauth'

type Params = { params: Promise<{ id: string }> }

// 연결 해제 — ADMIN 이상. 브랜드 설정 mailboxId 는 onDelete SetNull 로 자동 해제된다.
export async function DELETE(_req: NextRequest, { params }: Params) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID, { write: true })
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied
  const { id } = await params
  const spaceId = resolved.space.id

  // 발송(shared)과 직렬화 — 발송 중이면 끝날 때까지 기다린 뒤 삭제한다
  const removed = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${mailboxLockKey(id)}))`
    const row = await tx.inquiryMailbox.findFirst({
      where: { id, spaceId },
      select: { refreshTokenEnc: true, refreshTokenIv: true },
    })
    if (!row) return null
    await tx.inquiryMailbox.deleteMany({ where: { id, spaceId } })
    return row
  })
  if (!removed) return errorResponse('메일함을 찾을 수 없습니다', 404)

  // 삭제 뒤 Google 폐기는 시도만 — 실패해도 이미 삭제됐다
  try {
    await revokeGoogleToken(decryptPii(removed.refreshTokenEnc, removed.refreshTokenIv))
  } catch {
    // 복호화 실패 등 — 무시
  }
  return NextResponse.json({ ok: true })
}
