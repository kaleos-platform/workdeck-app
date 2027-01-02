/** 회사 관리 데이터 파기 — 미구독 파기(PURGERS)와 계정 삭제가 같이 쓴다. 열람 기록은 지우지 않는다. */
import type { Prisma } from '@/generated/prisma/client'
import { COMPANY_ADMIN_DECK_ID } from '@/lib/deck-routes'
import type { PurgeBatchResult, PurgeCounts } from '@/lib/hiring/purge'
import { prisma } from '@/lib/prisma'
import { recordFileDeletion } from './ledger'
import { PENDING_CLEANUP_AFTER_SEC, UPLOAD_URL_TTL_SEC } from './policy'
import { listCompanyFiles, removeCompanyFiles } from './storage'

export async function countCompanyAdmin(
  db: Prisma.TransactionClient,
  spaceId: string
): Promise<PurgeCounts> {
  const where = { spaceId }
  const [documents, profiles] = await Promise.all([
    db.companyDocument.count({ where }),
    db.companyLegalProfile.count({ where }),
  ])
  return { CompanyDocument: documents, CompanyLegalProfile: profiles }
}

export async function purgeCompanyAdminBatch(
  tx: Prisma.TransactionClient,
  spaceId: string
): Promise<PurgeBatchResult> {
  const where = { spaceId }
  const files = await tx.companyDocument.findMany({
    where,
    select: { storagePath: true, sizeBytes: true },
  })
  await recordFileDeletion(tx, spaceId, files, new Date())
  // 버전 self-FK 가 NO ACTION 이라 나눠 지우지 않고 Space 전체를 한 문장으로 지운다.
  const documents = await tx.companyDocument.deleteMany({ where })
  const profiles = await tx.companyLegalProfile.deleteMany({ where })
  return {
    done: true,
    deleted: { CompanyDocument: documents.count, CompanyLegalProfile: profiles.count },
    // 공통 파기의 ledgerIds 는 채용 원장 전용 — 회사 원장은 접두사 sweep 과 cron 이 비운다.
    ledgerIds: [],
  }
}

/**
 * 2차 최종 sweep 예약. 파기 시작 전에 발급한 업로드 URL 로 뒤늦게 올라온 파일을 cron 이 지운다.
 * 같은 기준 시각의 예약은 한 번만 남긴다(재실행 안전).
 */
export async function reserveSecondSweep(
  db: Prisma.TransactionClient,
  spaceId: string,
  startedAt: Date
) {
  const sweepCutoffAt = new Date(startedAt.getTime() + UPLOAD_URL_TTL_SEC * 1000)
  const existing = await db.companyFileDeletion.findFirst({
    where: { spaceId, sweepPrefix: true, sweepCutoffAt },
    select: { id: true },
  })
  if (existing) return
  await db.companyFileDeletion.create({
    data: {
      spaceId,
      paths: [],
      bytes: 0,
      sweepPrefix: true,
      sweepCutoffAt,
      claimableAt: new Date(Date.now() + PENDING_CLEANUP_AFTER_SEC * 1000),
    },
  })
}

/** 1차 sweep — `{spaceId}/` 아래 파일을 모두 지운다. 반환은 찾은 파일 수. */
export async function sweepCompanyFiles(spaceId: string): Promise<number> {
  const files = await listCompanyFiles(spaceId)
  // 지우지 못한 파일은 다음 호출에서 다시 잡힌다.
  if (files.length) await removeCompanyFiles(files.map((f) => f.path))
  return files.length
}

/** 미구독 파기의 sweep 단계 — 1차 sweep 뒤 2차 예약까지. */
export async function sweepPurgedSpace(spaceId: string): Promise<number> {
  const run = await prisma.deckDataPurge.findFirst({
    where: { spaceId, deckAppId: COMPANY_ADMIN_DECK_ID, status: 'RUNNING' },
    select: { startedAt: true },
  })
  const found = await sweepCompanyFiles(spaceId)
  await reserveSecondSweep(prisma, spaceId, run?.startedAt ?? new Date())
  return found
}
