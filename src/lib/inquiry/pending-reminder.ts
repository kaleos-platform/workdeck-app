import 'server-only'
import { prisma } from '@/lib/prisma'
import { buildAppUrl } from '@/lib/domain'
import { assertDeckWritable } from '@/lib/billing/entitlement'
import { INQUIRY_INBOX_PATH } from '@/lib/deck-routes'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { postInquiryChannelNote } from '@/lib/inquiry/notify'

const DAY_MS = 24 * 60 * 60 * 1000

/** 접수 후 24시간 지난 답장 대기 문의를 Space별로 재알림한다. 본문·연락처는 조회하지 않는다. */
export async function runInquiryPendingReminder(
  now: Date
): Promise<{ spaces: number; posted: number; failed: number }> {
  const groups = await prisma.inquiryConversation.groupBy({
    by: ['spaceId'],
    where: {
      status: { in: ['NEEDS_REPLY', 'DRAFT_READY'] },
      createdAt: { lte: new Date(now.getTime() - DAY_MS) },
    },
    _count: { _all: true },
    _min: { createdAt: true },
  })
  const result = { spaces: 0, posted: 0, failed: 0 }
  if (groups.length === 0) return result

  const channels = await prisma.spaceSlackChannel.findMany({
    where: {
      spaceId: { in: groups.map((group) => group.spaceId) },
      kind: { in: ['inquiry', 'approvals'] },
    },
    select: { spaceId: true },
  })
  const channelSpaces = new Set(channels.map((channel) => channel.spaceId))
  for (const group of groups) {
    if (!group._count._all || !group._min.createdAt || !channelSpaces.has(group.spaceId)) continue
    try {
      const deck = await prisma.deckInstance.findUnique({
        where: { spaceId_deckAppId: { spaceId: group.spaceId, deckAppId: INQUIRY_DECK_ID } },
        select: { isActive: true },
      })
      if (!deck?.isActive || (await assertDeckWritable(group.spaceId, INQUIRY_DECK_ID))) continue

      result.spaces++
      const days = Math.floor((now.getTime() - group._min.createdAt.getTime()) / DAY_MS)
      const sent = await postInquiryChannelNote(
        group.spaceId,
        `답장 대기 문의 ${group._count._all}건 — 가장 오래된 건 접수 후 ${days}일\n확인: ${buildAppUrl(`${INQUIRY_INBOX_PATH}?status=OPEN`)}`
      )
      if (sent.ok) result.posted++
      else result.failed++
    } catch {
      // 한 Space의 조회·전송 실패가 다른 Space의 재알림을 중단하지 않도록 한다.
      result.failed++
    }
  }
  return result
}
