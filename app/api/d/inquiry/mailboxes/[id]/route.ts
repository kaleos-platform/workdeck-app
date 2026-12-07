import { requireAal2 } from '@/lib/auth/mfa'
import { getAppOrigin } from '@/lib/domain'
import { z } from 'zod'
import { NextRequest, NextResponse } from 'next/server'
import { assertRole, errorResponse, resolveDeckContext } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { mailboxLockKey } from '@/lib/inquiry/gmail-config'
import { checkSendAsAddress } from '@/lib/inquiry/gmail-send'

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

const patchSchema = z.object({
  sendAsAddress: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toLowerCase() || null : v),
    z.string().max(254).email().nullable()
  ),
})

// 발신 주소(답장 From 별칭) 저장 — ADMIN 이상. Gmail send-as 에 등록·인증된 주소만 받는다(저장 시 1회 확인).
export async function PATCH(req: NextRequest, { params }: Params) {
  if (req.headers.get('origin') !== getAppOrigin()) {
    return errorResponse('잘못된 요청입니다', 403)
  }
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID, { write: true })
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied
  const mfaError = await requireAal2()
  if (mfaError) return mfaError
  const { id } = await params
  const spaceId = resolved.space.id

  const body = await req.json().catch(() => null)
  const parsed = patchSchema.safeParse(body)
  if (!parsed.success) return errorResponse('발신 주소 형식이 올바르지 않습니다', 400)

  const mailbox = await prisma.inquiryMailbox.findFirst({
    where: { id, spaceId },
    select: {
      emailAddress: true,
      refreshTokenEnc: true,
      refreshTokenIv: true,
      issuedClientId: true,
    },
  })
  if (!mailbox) return errorResponse('메일함을 찾을 수 없습니다', 404)

  // 연결 계정 주소와 같으면 별칭이 필요 없다
  const address =
    parsed.data.sendAsAddress === mailbox.emailAddress ? null : parsed.data.sendAsAddress

  // 외부 확인은 락 밖에서 — 발송(shared 락)을 오래 막지 않는다
  if (address) {
    const check = await checkSendAsAddress(spaceId, mailbox, address)
    if (check === 'reconnect')
      return errorResponse('발신 주소를 쓰려면 Gmail을 다시 연결해 주세요', 409)
    if (check === 'not_found')
      return errorResponse(
        'Gmail 「다른 주소에서 메일 보내기」에 등록·인증된 주소만 쓸 수 있습니다',
        400
      )
    if (check === 'error')
      return errorResponse('발신 주소를 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요', 502)
  }

  // 발송(shared)과 직렬화 — 발송 중이면 끝날 때까지 기다린 뒤 갱신한다
  const updated = await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${mailboxLockKey(id)}))`
      const { count } = await tx.inquiryMailbox.updateMany({
        where: { id, spaceId },
        data: { sendAsAddress: address },
      })
      return count > 0
    },
    { timeout: 45_000, maxWait: 10_000 }
  )
  if (!updated) return errorResponse('메일함을 찾을 수 없습니다', 404)
  return NextResponse.json({ ok: true, sendAsAddress: address })
}
