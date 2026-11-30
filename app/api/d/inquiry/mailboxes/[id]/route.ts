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
  const removed = await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${mailboxLockKey(id)}))`
      const row = await tx.inquiryMailbox.findFirst({
        where: { id, spaceId },
        select: { emailAddress: true, refreshTokenEnc: true, refreshTokenIv: true },
      })
      if (!row) return null
      await tx.inquiryMailbox.deleteMany({ where: { id, spaceId } })
      // 같은 Google 계정을 다른 Space 에서도 연결했으면 폐기하지 않는다 —
      // 같은 OAuth 클라이언트의 토큰 폐기는 그 계정의 다른 연결까지 끊을 수 있다.
      const shared = await tx.inquiryMailbox.count({ where: { emailAddress: row.emailAddress } })
      return { ...row, shared: shared > 0 }
      // 발송 트랜잭션(메일함 shared 락, 최대 30초)이 끝날 때까지 기다릴 수 있게 기본 5초보다 길게
    },
    { timeout: 45_000, maxWait: 10_000 }
  )
  if (!removed) return errorResponse('메일함을 찾을 수 없습니다', 404)
  if (removed.shared) return NextResponse.json({ ok: true })

  // 삭제 뒤 Google 폐기는 시도만 — 실패해도 이미 삭제됐다
  try {
    await revokeGoogleToken(decryptPii(removed.refreshTokenEnc, removed.refreshTokenIv))
  } catch {
    // 복호화 실패 등 — 무시
  }
  return NextResponse.json({ ok: true })
}
