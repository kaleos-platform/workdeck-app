// 모집 관리(recruiting) 업무 데이터 파기 — 체험 종료 후 미구독 공간용(src/lib/billing/data-purge.ts 가 호출).
// 공간·회원·결제·체험 이력은 남기고 업무 데이터만 지운다. 모든 쿼리는 spaceId 로 한정한다
// (spaceId NULL 인 샘플·글로벌 템플릿은 건드리지 않는다). 계획: docs/superpowers/plans/2026-11-30-unsubscribed-data-purge.md
import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { listCleanupFiles } from './cleanup-storage'
import { recordFileDeletions, runLedgerRows, tombstoneMigrationRecords } from './delete'
import { HIRING_ASSETS_BUCKET, HIRING_FILES_BUCKET } from './storage'

export const POSTING_BATCH = 20
export const APPLICATION_BATCH = 500

export type PurgeCounts = Record<string, number>

export type PurgeBatchResult = {
  done: boolean
  /** 이번 묶음에서 지운 건수(모델별) */
  deleted: PurgeCounts
  /** 이번 묶음에서 원장에 기록한 Storage 삭제 행 id — 커밋 뒤 runLedgerRows 로 즉시 삭제를 시도한다 */
  ledgerIds: string[]
}

function sessionPaths(files: unknown): string[] {
  if (!Array.isArray(files)) return []
  return files.flatMap((f) =>
    f && typeof (f as { path?: unknown }).path === 'string' ? [(f as { path: string }).path] : []
  )
}

const compact = (paths: Array<string | null | undefined>) =>
  paths.filter((p): p is string => typeof p === 'string' && p.length > 0)

export function addCounts(a: PurgeCounts, b: PurgeCounts): PurgeCounts {
  const out = { ...a }
  for (const [k, v] of Object.entries(b)) out[k] = (out[k] ?? 0) + v
  return out
}

/** dryRun·승인 화면용 — 지울 모델별 건수(개인정보 없음). */
export async function countRecruiting(
  db: Prisma.TransactionClient,
  spaceId: string
): Promise<PurgeCounts> {
  const where = { spaceId }
  const [
    postings,
    applications,
    applicationFiles,
    uploadSessions,
    contents,
    detailTemplates,
    positions,
    stores,
    blacklist,
    messageTemplates,
    pendingActions,
    migrationRecords,
  ] = await Promise.all([
    db.hiringPosting.count({ where }),
    db.hiringApplication.count({ where }),
    db.hiringApplicationFile.count({ where }),
    db.hiringUploadSession.count({ where }),
    db.hiringContent.count({ where }),
    db.hiringDetailTemplate.count({ where }),
    db.hiringPosition.count({ where }),
    db.hiringStore.count({ where }),
    db.hiringBlacklist.count({ where }),
    db.hiringMessageTemplate.count({ where }),
    db.agentPendingAction.count({ where: { spaceId, deckKey: 'recruiting' } }),
    db.hiringMigrationRecord.count({ where: { spaceId, sourceSnapshotEnc: { not: null } } }),
  ])
  return {
    postings,
    applications,
    applicationFiles,
    uploadSessions,
    contents,
    detailTemplates,
    positions,
    stores,
    blacklist,
    messageTemplates,
    pendingActions,
    migrationRecords,
  }
}

/**
 * 한 트랜잭션 분량을 지운다(지원서 ≤500 → 공고 ≤20 → 업로드 세션 ≤500 → 나머지 순).
 * done=true 가 될 때까지 호출부가 트랜잭션을 새로 열어 반복 호출한다. DB 가 비면 done.
 */
export async function purgeRecruitingBatch(
  tx: Prisma.TransactionClient,
  spaceId: string
): Promise<PurgeBatchResult> {
  const ledgerIds: string[] = []
  // 샘플 복사본 등 공간 밖(samples/…) 경로가 DB 에 있을 수 있어 `{spaceId}/` 아래만 기록한다.
  // 공간 소유인데 DB 참조가 없는 파일은 sweepSpaceFiles 가 잡는다.
  const record = async (bucket: string, paths: string[]) => {
    const own = paths.filter(
      (p) =>
        p.startsWith(`${spaceId}/`) && !p.split('/').some((part) => part === '.' || part === '..')
    )
    if (own.length) ledgerIds.push(...(await recordFileDeletions(tx, spaceId, own, bucket)))
  }

  // 1) 지원서 묶음 — 첨부·댓글·알림·지원 매장은 Cascade.
  const apps = await tx.hiringApplication.findMany({
    where: { spaceId },
    select: { id: true },
    take: APPLICATION_BATCH,
  })
  if (apps.length) {
    const ids = apps.map((a) => a.id)
    const files = await tx.hiringApplicationFile.findMany({
      where: { spaceId, applicationId: { in: ids } },
      select: { filePath: true },
    })
    const sessions = await tx.hiringUploadSession.findMany({
      where: { spaceId, applicationId: { in: ids } },
      select: { id: true, files: true },
    })
    const delSessions = await tx.hiringUploadSession.deleteMany({
      where: { id: { in: sessions.map((s) => s.id) } },
    })
    await tombstoneMigrationRecords(tx, spaceId, 'HiringApplication', ids)
    const delApps = await tx.hiringApplication.deleteMany({ where: { id: { in: ids }, spaceId } })
    await record(
      HIRING_FILES_BUCKET,
      compact([...files.map((f) => f.filePath), ...sessions.flatMap((s) => sessionPaths(s.files))])
    )
    return {
      done: false,
      deleted: {
        applications: delApps.count,
        applicationFiles: files.length,
        uploadSessions: delSessions.count,
      },
      ledgerIds,
    }
  }

  // 2) 공고 묶음 — 직무·매장·담당자·메일 설정·상세 블록은 Cascade. 지원서는 위에서 비웠다.
  const postings = await tx.hiringPosting.findMany({
    where: { spaceId },
    select: { id: true },
    take: POSTING_BATCH,
  })
  if (postings.length) {
    const ids = postings.map((p) => p.id)
    const contents = await tx.hiringContent.findMany({
      where: { spaceId, postingId: { in: ids } },
      select: { imagePath: true },
    })
    const sessions = await tx.hiringUploadSession.findMany({
      where: { spaceId, postingId: { in: ids } },
      select: { id: true, files: true },
    })
    const delSessions = await tx.hiringUploadSession.deleteMany({
      where: { id: { in: sessions.map((s) => s.id) } },
    })
    await tombstoneMigrationRecords(tx, spaceId, 'HiringPosting', ids)
    const delPostings = await tx.hiringPosting.deleteMany({ where: { id: { in: ids }, spaceId } })
    await record(HIRING_ASSETS_BUCKET, compact(contents.map((c) => c.imagePath)))
    await record(HIRING_FILES_BUCKET, compact(sessions.flatMap((s) => sessionPaths(s.files))))
    return {
      done: false,
      deleted: {
        postings: delPostings.count,
        contents: contents.length,
        uploadSessions: delSessions.count,
      },
      ledgerIds,
    }
  }

  // 3) 남은 업로드 세션(공고·지원서 없이 남은 것) 묶음
  const sessions = await tx.hiringUploadSession.findMany({
    where: { spaceId },
    select: { id: true, files: true },
    take: APPLICATION_BATCH,
  })
  if (sessions.length) {
    const delSessions = await tx.hiringUploadSession.deleteMany({
      where: { id: { in: sessions.map((s) => s.id) } },
    })
    await record(HIRING_FILES_BUCKET, compact(sessions.flatMap((s) => sessionPaths(s.files))))
    return { done: false, deleted: { uploadSessions: delSessions.count }, ledgerIds }
  }

  // 4) 나머지 공간 소유 데이터 — spaceId = 공간 조건 필수(NULL 샘플은 조건에 안 걸린다).
  const [contents, templates] = await Promise.all([
    tx.hiringContent.findMany({ where: { spaceId }, select: { imagePath: true } }),
    tx.hiringDetailTemplate.findMany({ where: { spaceId }, select: { imagePath: true } }),
  ])
  const deleted: PurgeCounts = {}
  // 템플릿 삭제가 그 블록(templateId)도 지우므로 먼저 spaceId 블록을 센 뒤 함께 지운다.
  deleted.contents = (await tx.hiringContent.deleteMany({ where: { spaceId } })).count
  deleted.detailTemplates = (await tx.hiringDetailTemplate.deleteMany({ where: { spaceId } })).count
  deleted.positions = (await tx.hiringPosition.deleteMany({ where: { spaceId } })).count
  deleted.stores = (await tx.hiringStore.deleteMany({ where: { spaceId } })).count
  deleted.blacklist = (await tx.hiringBlacklist.deleteMany({ where: { spaceId } })).count
  deleted.messageTemplates = (
    await tx.hiringMessageTemplate.deleteMany({ where: { spaceId } })
  ).count
  await tx.hiringMessageSeed.deleteMany({ where: { spaceId } })
  // 회사 정보는 작업 공간 공용(문의 답장 등)이라 지우지 않고, 모집 전용 표시 설정만 되돌린다.
  await tx.companyProfile.updateMany({ where: { spaceId }, data: { showIntro: true } })
  deleted.pendingActions = (
    await tx.agentPendingAction.deleteMany({ where: { spaceId, deckKey: 'recruiting' } })
  ).count
  // 이관 원장 — 앞 단계에서 못 비운 나머지(직무·매장·템플릿 대상)도 모두 비운다. 행은 남긴다(재이관 방지).
  await tx.$executeRaw`
    UPDATE "HiringMigrationRecord"
    SET "sourceSnapshotEnc" = NULL, "sourceSnapshotIv" = NULL,
        "metadata" = (CASE WHEN jsonb_typeof("metadata") = 'object' THEN "metadata" ELSE '{}'::jsonb END) || jsonb_build_object('deletedAt', ${new Date().toISOString()}::text)
    WHERE "spaceId" = ${spaceId} AND "sourceSnapshotEnc" IS NOT NULL`
  await record(
    HIRING_ASSETS_BUCKET,
    compact([...contents.map((c) => c.imagePath), ...templates.map((t) => t.imagePath)])
  )
  return { done: true, deleted, ledgerIds }
}

// 공간 접두사로 목록을 돌릴 때 빈 접두사(=버킷 전체)가 되지 않게 형식을 확인한다.
const SPACE_ID = /^[A-Za-z0-9_-]{10,}$/

/**
 * DB 에 없는 고아 파일까지 찾는 마지막 단계 — 두 버킷의 `{spaceId}/` 아래 전수를 원장에 넣고 삭제를 시도한다.
 * 찾은 파일 수를 반환한다(0 이어야 파기 완료).
 */
export async function sweepSpaceFiles(spaceId: string): Promise<number> {
  if (!SPACE_ID.test(spaceId)) throw Error('invalid space id')
  let found = 0
  for (const bucket of [HIRING_FILES_BUCKET, HIRING_ASSETS_BUCKET]) {
    const paths = await listCleanupFiles(bucket, spaceId)
    if (!paths.length) continue
    found += paths.length
    const ids = await prisma.$transaction((tx) => recordFileDeletions(tx, spaceId, paths, bucket), {
      timeout: 30_000,
    })
    await runLedgerRows(ids)
  }
  return found
}
