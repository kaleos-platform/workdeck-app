/** 문의 첨부 정리 — 종결 30일 지난 대화의 첨부를 원장으로 옮기고, 기한 된 원장(재시도 포함)을 Storage 에서 지운다. 로그·알림에 경로를 남기지 않는다. */
import * as Sentry from '@sentry/nextjs'
import { prisma } from '@/lib/prisma'
import { drainLedger, ledgerLiveAttachments } from './ledger'
import { INQUIRY_ATTACH_RETENTION_DAYS } from './policy'

const BATCH = 100
const STUCK_ATTEMPTS = 3

export async function runInquiryAttachmentCleanup(
  now = new Date()
): Promise<{ expired: number; retried: number; failed: number }> {
  const cutoff = new Date(now.getTime() - INQUIRY_ATTACH_RETENTION_DAYS * 86_400_000)
  const convs = await prisma.inquiryConversation.findMany({
    where: {
      status: { in: ['REPLIED', 'RESOLVED_NO_REPLY'] },
      closedAt: { lte: cutoff },
      attachments: { some: { deletedAt: null } },
    },
    select: { id: true },
    take: BATCH,
  })

  const ids = new Set<string>()
  let expired = 0
  let markFailed = 0
  for (const { id } of convs) {
    try {
      const r = await prisma.$transaction((tx) =>
        ledgerLiveAttachments(tx, { conversationId: id }, 'mark', now)
      )
      r.ledgerIds.forEach((l) => ids.add(l))
      expired++
    } catch {
      markFailed++
      console.error('[inquiry-attachment-cleanup] mark failed')
    }
  }

  const due = await prisma.inquiryFileDeletion.findMany({
    where: { claimableAt: { lte: now } },
    orderBy: { claimableAt: 'asc' },
    select: { id: true },
    take: BATCH,
  })
  due.forEach((d) => ids.add(d.id))
  // 새 Date: mark 로 now 에 만든 원장도 claim 되도록.
  const drained = await drainLedger([...ids], new Date())

  const stuck = await prisma.inquiryFileDeletion.count({
    where: { attempts: { gte: STUCK_ATTEMPTS } },
  })
  if (stuck > 0)
    Sentry.captureMessage('inquiry attachment deletion stuck', { extra: { count: stuck } })

  return { expired, retried: drained.done, failed: drained.failed + markFailed }
}
