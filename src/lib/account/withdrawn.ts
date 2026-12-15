import { prisma } from '@/lib/prisma'
import type { Prisma } from '@/generated/prisma/client'
import { hmacBlindIndex } from '@/lib/crypto/blind-index'

/**
 * 탈퇴 신청(유예·삭제 진행 중) 계정인지 — 인증 경로마다 미인증으로 처리하는 데 쓴다.
 * User 행이 아직 없는 신규 가입 직후는 탈퇴가 아니다.
 */
export async function isUserWithdrawn(userId: string): Promise<boolean> {
  const row = await prisma.user.findUnique({
    where: { id: userId },
    select: { withdrawalStatus: true },
  })
  return Boolean(row?.withdrawalStatus)
}

/**
 * 소유자 전원이 탈퇴 신청한 공간인지 — 유예 30일 동안 공개 접수(채용 지원·문의)를 받지 않는다.
 * 받은 개인정보는 아무도 열람하지 못한 채 삭제 승인 때 지워지기 때문이다. 공동 소유 공간은 그대로.
 */
export async function isSpaceOwnerWithdrawing(spaceId: string): Promise<boolean> {
  const owners = await prisma.spaceMember.findMany({
    where: { spaceId, role: 'OWNER' },
    select: { user: { select: { withdrawalStatus: true } } },
  })
  return owners.length > 0 && owners.every((o) => o.user.withdrawalStatus !== null)
}

/** 체험 중복 방지용 이메일 해시. 키가 없으면 throw — 해시 없이 보관 행을 만들지 않는다. */
export function customerEmailHash(email: string) {
  return hmacBlindIndex('CUSTOMER_HMAC_KEY', email.trim().toLowerCase())
}

/** 탈퇴(삭제)한 계정이 같은 이메일로 다시 가입했을 때 이미 체험한 업무 id 들. 키가 없으면 검사하지 않는다. */
export async function withdrawnTrialDecks(
  emails: string[],
  deckAppIds: string[],
  db: Prisma.TransactionClient = prisma
): Promise<string[]> {
  if (!emails.length || !deckAppIds.length || !process.env.CUSTOMER_HMAC_KEY) return []
  const rows = await db.withdrawnCustomer.findMany({
    where: {
      emailHash: { in: emails.map(customerEmailHash) },
      trialDeckIds: { hasSome: deckAppIds },
    },
    select: { trialDeckIds: true },
  })
  const used = new Set(rows.flatMap((r) => r.trialDeckIds))
  return deckAppIds.filter((id) => used.has(id))
}
