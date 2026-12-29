/** 문의 첨부 삭제 원장 — 대화·Space 삭제 때 파일 경로를 DB 트랜잭션 안에서 원장에 옮기고, 커밋 뒤 Storage 에서 지운다. 경로는 로그에 남기지 않는다. */
import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { removeInquiryFiles } from './storage'

const LEASE_MS = 10 * 60 * 1000

type Where = { conversationId: string } | { spaceIds: string[] }

/**
 * 살아 있는(deletedAt null) 첨부를 Space별 원장 행으로 옮긴다.
 * 'delete': 그 대화·Space의 첨부 행 전부 삭제(mark된 것 포함 — Restrict FK). 'mark': 살아 있던 것에 deletedAt=now.
 */
export async function ledgerLiveAttachments(
  tx: Prisma.TransactionClient,
  where: Where,
  mode: 'delete' | 'mark',
  now: Date
): Promise<{ ledgerIds: string[]; paths: string[] }> {
  const scope: Prisma.InquiryAttachmentWhereInput =
    'conversationId' in where
      ? { conversationId: where.conversationId }
      : { spaceId: { in: where.spaceIds } }
  // 'delete' 는 mark 된 행까지 읽어 id 로 지운다: 읽은 뒤 동시에 커밋된 행은 남아 Restrict FK 가 트랜잭션을 실패시킨다(안전한 실패).
  const all = await tx.inquiryAttachment.findMany({
    where: mode === 'delete' ? scope : { ...scope, deletedAt: null },
    select: { id: true, spaceId: true, path: true, sizeBytes: true, deletedAt: true },
  })
  const live = all.filter((a) => a.deletedAt == null)
  const bySpace = new Map<string, { paths: string[]; bytes: number }>()
  for (const a of live) {
    const g = bySpace.get(a.spaceId) ?? { paths: [], bytes: 0 }
    g.paths.push(a.path)
    g.bytes += a.sizeBytes
    bySpace.set(a.spaceId, g)
  }
  const ledgerIds: string[] = []
  for (const [spaceId, g] of bySpace) {
    const row = await tx.inquiryFileDeletion.create({
      data: { spaceId, paths: g.paths, bytes: g.bytes, claimableAt: now },
      select: { id: true },
    })
    ledgerIds.push(row.id)
  }
  if (mode === 'delete') {
    if (all.length > 0)
      await tx.inquiryAttachment.deleteMany({ where: { id: { in: all.map((a) => a.id) } } })
  } else if (live.length > 0)
    await tx.inquiryAttachment.updateMany({
      where: { ...scope, deletedAt: null },
      data: { deletedAt: now },
    })
  return { ledgerIds, paths: live.map((a) => a.path) }
}

/** 원장마다 lease 로 잡고 파일을 지운다. 이미 잡힌 원장은 건너뛴다. 실패는 원장에 남겨 cron 이 재시도. */
export async function drainLedger(
  ledgerIds: string[],
  now: Date
): Promise<{ done: number; failed: number }> {
  let done = 0
  let failed = 0
  for (const id of ledgerIds) {
    try {
      const claimed = await prisma.inquiryFileDeletion.updateMany({
        where: { id, claimableAt: { lte: now } },
        data: { claimableAt: new Date(now.getTime() + LEASE_MS) },
      })
      if (claimed.count === 0) continue
      const row = await prisma.inquiryFileDeletion.findUnique({
        where: { id },
        select: { paths: true },
      })
      if (!row) continue
      const res = await removeInquiryFiles(row.paths as string[])
      if (res.failed.length === 0) {
        await prisma.inquiryFileDeletion.deleteMany({ where: { id } })
        done++
      } else {
        await prisma.inquiryFileDeletion.updateMany({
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
      console.error('inquiry ledger drain failed')
      failed++
    }
  }
  return { done, failed }
}
