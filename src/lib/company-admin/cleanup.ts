/** 서류 파일 정리 — 확정되지 않은 업로드를 원장으로 옮기고, 기한 된 원장(재시도 포함)을 Storage 에서 지운다. */
import * as Sentry from '@sentry/nextjs'
import { prisma } from '@/lib/prisma'
import { drainLedger, recordFileDeletion } from './ledger'
import { PENDING_CLEANUP_AFTER_SEC } from './policy'

const BATCH = 100
const STUCK_ATTEMPTS = 3

export async function runCompanyFileCleanup(now = new Date()) {
  const createdAt = { lt: new Date(now.getTime() - PENDING_CLEANUP_AFTER_SEC * 1000) }
  const stale = await prisma.companyDocument.findMany({
    where: { status: 'PENDING', createdAt },
    select: { id: true, spaceId: true, storagePath: true, sizeBytes: true },
    take: BATCH,
  })
  let expired = 0
  let failed = 0
  for (const doc of stale) {
    try {
      // 그 사이 confirm 된 행은 조건에 걸리지 않아 파일이 남는다.
      expired += await prisma.$transaction(async (tx) => {
        const { count } = await tx.companyDocument.deleteMany({
          where: { id: doc.id, status: 'PENDING', createdAt },
        })
        if (count === 1) await recordFileDeletion(tx, doc.spaceId, [doc], now)
        return count
      })
    } catch {
      failed++
      console.error('[company-admin-file-cleanup] pending cleanup failed')
    }
  }

  // 위에서 now 로 만든 원장도 잡히도록 새 Date.
  const claimAt = new Date(Math.max(Date.now(), now.getTime()))
  const due = await prisma.companyFileDeletion.findMany({
    where: { sweepPrefix: false, claimableAt: { lte: claimAt } },
    orderBy: { claimableAt: 'asc' },
    select: { id: true },
    take: BATCH,
  })
  const drained = await drainLedger(
    due.map((d) => d.id),
    claimAt
  )

  const stuck = await prisma.companyFileDeletion.count({
    where: { attempts: { gte: STUCK_ATTEMPTS } },
  })
  if (stuck > 0) Sentry.captureMessage('company file deletion stuck', { extra: { count: stuck } })

  return { expired, drained: drained.done, failed: failed + drained.failed }
}
