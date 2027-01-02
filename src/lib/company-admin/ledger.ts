/** 서류 파일 삭제 원장 — 행 삭제와 같은 트랜잭션에서 경로를 옮기고, 커밋 뒤 Storage 에서 지운다. 경로는 로그에 남기지 않는다. */
import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { removeCompanyFiles } from './storage'

const LEASE_MS = 10 * 60 * 1000

export async function recordFileDeletion(
  tx: Prisma.TransactionClient,
  spaceId: string,
  files: { storagePath: string; sizeBytes: number }[],
  claimableAt: Date
): Promise<string | null> {
  if (files.length === 0) return null
  const row = await tx.companyFileDeletion.create({
    data: {
      spaceId,
      paths: files.map((f) => f.storagePath),
      bytes: files.reduce((sum, f) => sum + f.sizeBytes, 0),
      claimableAt,
    },
    select: { id: true },
  })
  return row.id
}

/** 원장마다 lease 로 잡고 파일을 지운다. 접두사 sweep 행은 건드리지 않는다. 실패는 원장에 남겨 cron 이 재시도. */
export async function drainLedger(ids: string[], now: Date) {
  let done = 0
  let failed = 0
  for (const id of ids) {
    try {
      const claimed = await prisma.companyFileDeletion.updateMany({
        where: { id, sweepPrefix: false, claimableAt: { lte: now } },
        data: { claimableAt: new Date(now.getTime() + LEASE_MS) },
      })
      if (claimed.count === 0) continue
      const row = await prisma.companyFileDeletion.findUnique({
        where: { id },
        select: { paths: true },
      })
      if (!row) continue
      const res = await removeCompanyFiles(row.paths as string[])
      if (res.failed.length === 0) {
        await prisma.companyFileDeletion.deleteMany({ where: { id } })
        done++
      } else {
        await prisma.companyFileDeletion.updateMany({
          where: { id },
          data: {
            paths: res.failed,
            attempts: { increment: 1 },
            lastError: 'storage remove failed',
            claimableAt: now,
          },
        })
        failed++
      }
    } catch {
      console.error('company file ledger drain failed')
      failed++
    }
  }
  return { done, failed }
}
