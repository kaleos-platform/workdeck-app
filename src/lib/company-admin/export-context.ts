/** 내보내기 공통 권한 — deck 설치·만료(canUseDeck)를 보지 않는다. 파기 전 Space 는 만료 상태이기 때문이다. */
import { errorResponse, resolveRequestedSpaceContext } from '@/lib/api-helpers'
import { hasRole } from '@/lib/auth/roles'
import { COMPANY_ADMIN_DECK_ID } from '@/lib/deck-routes'
import { prisma } from '@/lib/prisma'

export async function resolveExportContext(spaceId: string) {
  const resolved = await resolveRequestedSpaceContext(spaceId)
  if ('error' in resolved) return resolved
  if (!hasRole(resolved.role, 'ADMIN'))
    return { error: errorResponse('서류 내보내기는 OWNER·ADMIN만 할 수 있습니다', 403) }

  const purged = await prisma.deckDataPurge.findFirst({
    where: { spaceId, deckAppId: COMPANY_ADMIN_DECK_ID, status: 'DONE' },
    select: { id: true },
  })
  // 파기 뒤 다시 구독해 새로 올린 서류가 있으면 내보낼 수 있다.
  if (
    purged &&
    (await prisma.companyDocument.count({ where: { spaceId, status: 'ACTIVE' } })) === 0
  ) {
    return { error: errorResponse('보관 기간이 지나 서류를 삭제했습니다', 410) }
  }
  return resolved
}
