/** 기능 전체 롤백 R3 — 서류 파일을 삭제 원장으로 옮긴다. 열람 기록·회사 유형은 건드리지 않는다. */
import { prisma } from '@/lib/prisma'
import { recordFileDeletion } from './ledger'
import { PENDING_CLEANUP_AFTER_SEC } from './policy'
import { listCompanyFiles, listCompanySpaceFolders, removeCompanyFiles } from './storage'

/** 버킷에 남은 객체 — 행이 없는 고아만 있는 Space 도 폴더로 찾는다. */
async function remainingObjects(spaceIds: string[]) {
  const ids = new Set([...spaceIds, ...(await listCompanySpaceFolders())])
  const paths: string[] = []
  for (const id of ids) paths.push(...(await listCompanyFiles(id)).map((f) => f.path))
  return paths
}

/**
 * dry-run 은 세기만 한다. apply 는 Space 별 한 트랜잭션으로 옮기므로 중간에 실패해도 다시 실행하면 된다.
 * 원장이 빈 뒤의 apply 는 버킷에 남은 객체까지 지운다.
 */
export async function drainCompanyDocuments(apply: boolean, now = new Date()) {
  const spaces = await prisma.companyDocument.findMany({
    distinct: ['spaceId'],
    select: { spaceId: true },
  })
  const documents = await prisma.companyDocument.count()
  let moved = 0
  if (apply) {
    for (const { spaceId } of spaces) {
      moved += await prisma.$transaction(async (tx) => {
        const rows = await tx.companyDocument.findMany({
          where: { spaceId },
          select: { storagePath: true, sizeBytes: true, status: true, createdAt: true },
        })
        await recordFileDeletion(
          tx,
          spaceId,
          rows.filter((r) => r.status === 'ACTIVE'),
          now
        )
        // 확정 전 업로드는 URL 이 살아 있을 수 있어 만료 뒤에 지운다.
        const pending = rows.filter((r) => r.status === 'PENDING')
        if (pending.length) {
          const latest = Math.max(...pending.map((r) => r.createdAt.getTime()))
          const after = new Date(latest + PENDING_CLEANUP_AFTER_SEC * 1000)
          await recordFileDeletion(tx, spaceId, pending, after)
        }
        // 버전 self-FK 가 NO ACTION 이라 Space 전체를 한 문장으로 지운다.
        return (await tx.companyDocument.deleteMany({ where: { spaceId } })).count
      })
    }
  }

  const ledger = await prisma.companyFileDeletion.findMany({ select: { spaceId: true } })
  const spaceIds = [...spaces, ...ledger].map((r) => r.spaceId)
  let objects = await remainingObjects(spaceIds)
  if (apply && ledger.length === 0 && objects.length) {
    await removeCompanyFiles(objects)
    objects = await remainingObjects(spaceIds)
  }
  return { documents, moved, ledgerRows: ledger.length, bucketObjects: objects.length }
}
