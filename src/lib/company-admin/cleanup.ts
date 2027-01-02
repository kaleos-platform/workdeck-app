/** 서류 파일 정리 — 미확정 업로드 → 원장, 기한 된 원장 삭제, 2차 sweep, 열람 기록 2년 보관. 경로는 로그에 남기지 않는다. */
import * as Sentry from '@sentry/nextjs'
import { prisma } from '@/lib/prisma'
import { drainLedger, recordFileDeletion } from './ledger'
import { PENDING_CLEANUP_AFTER_SEC } from './policy'
import { listCompanyFiles, removeCompanyFiles } from './storage'

const BATCH = 100
const STUCK_ATTEMPTS = 3
const SWEEP_BATCH = 20
const SWEEP_LEASE_MS = 10 * 60 * 1000
const LOG_BATCH = 1000
const LOG_MAX_BATCHES = 20
const LOG_RETENTION_YEARS = 2

/**
 * 2차 최종 sweep. 서류 행이 없고(고아) 기준 시각 전에 만들어진 객체만 지운다 — 재구독 뒤 올린 파일은 남는다.
 * 지울 것이 없으면 예약 행을 지우고, 있었으면 남겨 다음 회차(30분 뒤)에 다시 확인한다.
 */
async function sweepReserved(now: Date) {
  const rows = await prisma.companyFileDeletion.findMany({
    where: { sweepPrefix: true, claimableAt: { lte: now } },
    orderBy: { claimableAt: 'asc' },
    select: { id: true, spaceId: true, sweepCutoffAt: true },
    take: SWEEP_BATCH,
  })
  let swept = 0
  let failed = 0
  for (const row of rows) {
    const retry = (lastError: string) =>
      prisma.companyFileDeletion.updateMany({
        where: { id: row.id },
        data: { attempts: { increment: 1 }, lastError, claimableAt: now },
      })
    try {
      const claimed = await prisma.companyFileDeletion.updateMany({
        where: { id: row.id, sweepPrefix: true, claimableAt: { lte: now } },
        data: { claimableAt: new Date(now.getTime() + SWEEP_LEASE_MS) },
      })
      if (claimed.count === 0) continue
      // 객체를 먼저 나열하고 행을 나중에 읽는다 — 반대면 그 사이 올라온 파일이 고아로 보인다.
      const files = await listCompanyFiles(row.spaceId)
      const docs = files.length
        ? await prisma.companyDocument.findMany({
            where: { storagePath: { in: files.map((f) => f.path) } },
            select: { storagePath: true },
          })
        : []
      const kept = new Set(docs.map((d) => d.storagePath))
      const cutoff = row.sweepCutoffAt
      const orphans = files.filter(
        (f) => !kept.has(f.path) && !!f.createdAt && !!cutoff && f.createdAt < cutoff
      )
      if (orphans.length === 0) {
        await prisma.companyFileDeletion.deleteMany({ where: { id: row.id } })
        swept++
        continue
      }
      await removeCompanyFiles(orphans.map((f) => f.path))
      await retry('files remaining')
    } catch {
      console.error('[company-admin-file-cleanup] prefix sweep failed')
      failed++
      await retry('sweep failed').catch(() => undefined)
    }
  }
  return { swept, failed }
}

/** 2년 지난 열람 기록 삭제 — 하루 한 번(KST 03시 첫 회차 = UTC 18:00~18:29). */
async function deleteExpiredAccessLogs(now: Date) {
  if (now.getUTCHours() !== 18 || now.getUTCMinutes() >= 30) return 0
  const before = new Date(now)
  before.setUTCFullYear(before.getUTCFullYear() - LOG_RETENTION_YEARS)
  let deleted = 0
  // ponytail: 회차당 2만 건 상한(maxDuration 60초) — 남으면 다음 날 이어서 지운다.
  for (let i = 0; i < LOG_MAX_BATCHES; i++) {
    const rows = await prisma.companyDocumentAccessLog.findMany({
      where: { createdAt: { lt: before } },
      select: { id: true },
      take: LOG_BATCH,
    })
    if (rows.length === 0) break
    const res = await prisma.companyDocumentAccessLog.deleteMany({
      where: { id: { in: rows.map((r) => r.id) } },
    })
    deleted += res.count
    if (rows.length < LOG_BATCH) break
  }
  return deleted
}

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

  const sweeps = await sweepReserved(claimAt)
  const expiredLogs = await deleteExpiredAccessLogs(now)

  const stuck = await prisma.companyFileDeletion.count({
    where: { attempts: { gte: STUCK_ATTEMPTS } },
  })
  if (stuck > 0) Sentry.captureMessage('company file deletion stuck', { extra: { count: stuck } })

  return {
    expired,
    drained: drained.done,
    swept: sweeps.swept,
    expiredLogs,
    failed: failed + drained.failed + sweeps.failed,
  }
}
