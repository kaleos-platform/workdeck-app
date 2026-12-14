import { prisma } from '@/lib/prisma'
import type { ServiceNoticeLevel } from '@/generated/prisma/enums'

export type ServiceNoticeView = {
  id: string
  level: ServiceNoticeLevel
  message: string
  linkUrl: string | null
  updatedAt: string
}

/**
 * 지금 표시할 안내 공지 1개(활성·기간 안·가장 최근 시작). 캐시하지 않는다 — 인덱스 단건 조회.
 * DB 오류는 null: 배너 때문에 화면이 깨지지 않게 한다.
 */
export async function getActiveServiceNotice(now = new Date()): Promise<ServiceNoticeView | null> {
  try {
    const n = await prisma.serviceNotice.findFirst({
      where: {
        active: true,
        startsAt: { lte: now },
        OR: [{ endsAt: null }, { endsAt: { gt: now } }],
      },
      orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
      select: { id: true, level: true, message: true, linkUrl: true, updatedAt: true },
    })
    return n && { ...n, updatedAt: n.updatedAt.toISOString() }
  } catch {
    return null
  }
}
