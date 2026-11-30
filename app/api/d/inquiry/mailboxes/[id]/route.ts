import { NextRequest, NextResponse } from 'next/server'
import { assertRole, errorResponse, resolveDeckContext } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { mailboxLockKey } from '@/lib/inquiry/gmail-config'

type Params = { params: Promise<{ id: string }> }

// 연결 해제 — ADMIN 이상. 브랜드 설정 mailboxId 는 onDelete SetNull 로 자동 해제된다.
// Google 토큰은 철회(revoke)하지 않는다 — 같은 프로젝트의 다른 연결까지 끊을 수 있고 공유 여부를 알 수 없다.
// 고객이 Google 계정 → 보안 → 서드파티 앱에서 직접 철회한다(화면 안내).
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
      const { count } = await tx.inquiryMailbox.deleteMany({ where: { id, spaceId } })
      return count > 0
    },
    // 발송 트랜잭션(메일함 shared 락, 최대 30초)이 끝날 때까지 기다릴 수 있게 기본 5초보다 길게
    { timeout: 45_000, maxWait: 10_000 }
  )
  if (!removed) return errorResponse('메일함을 찾을 수 없습니다', 404)
  return NextResponse.json({ ok: true })
}
