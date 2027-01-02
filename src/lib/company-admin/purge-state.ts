import { COMPANY_ADMIN_DECK_ID } from '@/lib/deck-routes'
import { prisma } from '@/lib/prisma'

/** 파기 중이면 새 업로드를 받지 않는다 — 기존 파기 기록을 그대로 표시로 쓴다. */
export async function isPurging(spaceId: string): Promise<boolean> {
  const [purge, deletion] = await Promise.all([
    prisma.deckDataPurge.findFirst({
      where: { spaceId, deckAppId: COMPANY_ADMIN_DECK_ID, status: { in: ['APPROVED', 'RUNNING'] } },
      select: { id: true },
    }),
    // BLOCKED 는 종료 상태라 파기 중이 아니다.
    prisma.accountDeletionJob.findFirst({
      where: { soloSpaceIds: { has: spaceId }, stage: { notIn: ['DONE', 'BLOCKED'] } },
      select: { id: true },
    }),
  ])
  return Boolean(purge || deletion)
}
