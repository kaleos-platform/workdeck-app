/** 문의 사진 업로드 허가 — 접수 직후 한 번 발급, 해시만 저장, 일회 소비. */
import crypto from 'node:crypto'
import type { Prisma } from '@/generated/prisma/client'
import { INQUIRY_ATTACH_GRANT_TTL_MS } from './policy'

type Db = Pick<Prisma.TransactionClient, 'inquiryConversation'>

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/
const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex')

/** base64url 32바이트 = 43자 */
export function isAttachTokenFormat(token: string): boolean {
  return TOKEN_RE.test(token)
}

export async function issueAttachGrant(
  tx: Db,
  conversationId: string,
  now: Date
): Promise<{ token: string; expiresAt: string }> {
  const token = crypto.randomBytes(32).toString('base64url')
  const expiresAt = new Date(now.getTime() + INQUIRY_ATTACH_GRANT_TTL_MS)
  await tx.inquiryConversation.update({
    where: { id: conversationId },
    data: { attachGrantHash: hashToken(token), attachGrantExpiresAt: expiresAt },
  })
  return { token, expiresAt: expiresAt.toISOString() }
}

/** 소비하지 않고 유효 여부만 확인 — 본문 파싱 전 빠른 거절용 */
export async function peekAttachGrant(
  db: Db,
  formUuid: string,
  token: string,
  now: Date
): Promise<boolean> {
  if (!isAttachTokenFormat(token)) return false
  const row = await db.inquiryConversation.findFirst({
    where: {
      attachGrantHash: hashToken(token),
      attachGrantExpiresAt: { gt: now },
      form: { uuid: formUuid },
    },
    select: { id: true },
  })
  return !!row
}

/** 원자적 일회 소비 — 동시 2회면 하나만 성공 */
export async function consumeAttachGrant(
  db: Db,
  formUuid: string,
  token: string,
  now: Date
): Promise<{ conversationId: string; spaceId: string } | null> {
  if (!isAttachTokenFormat(token)) return null
  const hash = hashToken(token)
  const where = {
    attachGrantHash: hash,
    attachGrantExpiresAt: { gt: now },
    form: { uuid: formUuid },
  }
  const row = await db.inquiryConversation.findFirst({ where, select: { id: true, spaceId: true } })
  if (!row) return null
  const { count } = await db.inquiryConversation.updateMany({
    where: { id: row.id, ...where },
    data: { attachGrantHash: null, attachGrantExpiresAt: null },
  })
  return count === 1 ? { conversationId: row.id, spaceId: row.spaceId } : null
}
