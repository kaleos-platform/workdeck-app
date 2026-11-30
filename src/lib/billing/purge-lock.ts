// 파기 잠금 — 데이터 파기가 RUNNING 인 공간에서 구독 청구·체험 연장·오프닝 이전이 시작되지 않게 한다.
// 파기 시작(data-purge.ts)과 아래 가드가 같은 공간 단위 advisory lock 을 잡아 서로 직렬화한다.
import type { Prisma } from '@/generated/prisma/client'

export const PURGE_RUNNING_MESSAGE = '데이터 삭제가 진행 중이라 끝난 뒤 다시 구독할 수 있어요'

/** 트랜잭션 안에서 공간 파기 잠금을 잡는다(트랜잭션 종료 시 자동 해제). */
export async function lockSpacePurge(tx: Prisma.TransactionClient, spaceId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'deck-purge:' + spaceId}))`
}

/** 잠금을 잡은 뒤 그 공간에 RUNNING 파기가 있는지 본다. 호출부가 자기 오류 타입으로 거절한다. */
export async function isPurgeRunning(tx: Prisma.TransactionClient, spaceId: string) {
  await lockSpacePurge(tx, spaceId)
  const running = await tx.deckDataPurge.findFirst({
    where: { spaceId, status: 'RUNNING' },
    select: { id: true },
  })
  return Boolean(running)
}
