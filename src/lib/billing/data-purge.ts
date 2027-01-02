// 체험 종료 후 미구독 업무 데이터 파기 오케스트레이션(cron 1회 = 안내 발송 → 원장 후보 → 승인된 1건 실행).
// 판정 규칙은 data-purge-core.ts(순수), 업무별 삭제는 purger 등록부. 계획: docs/superpowers/plans/2026-11-30-unsubscribed-data-purge.md
import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { buildAppUrl } from '@/lib/domain'
import { sendSystemNotification } from '@/lib/slack/send-notification'
import { subscribeLinkPath } from '@/lib/billing/subscribe-link'
import { formatFrom, sendEmail } from '@/lib/email/send'
import { resolveEntitlement } from '@/lib/billing/entitlement'
import {
  judge,
  judgeNotice,
  noticeDates,
  type PurgeJudgeInput,
} from '@/lib/billing/data-purge-core'
import { buildPurgeNoticeEmail } from '@/lib/billing/purge-notice'
import {
  countCompanyAdmin,
  purgeCompanyAdminBatch,
  sweepPurgedSpace,
} from '@/lib/company-admin/purge'
import { companyExportLinkPath } from '@/lib/company-admin/export'
import { lockSpacePurge } from '@/lib/billing/purge-lock'
import { isDefiniteRejection, isUniqueViolation } from '@/lib/billing/trial-notice'
import { purgeEligibleAt } from '@/lib/billing/trial-days'
import { processRow, runLedgerRows } from '@/lib/hiring/delete'
import {
  addCounts,
  countRecruiting,
  purgeRecruitingBatch,
  sweepSpaceFiles,
  type PurgeBatchResult,
  type PurgeCounts,
} from '@/lib/hiring/purge'

const DAY_MS = 24 * 60 * 60 * 1000
/** 안내 메일 1회 실행당 상한 */
export const MAX_NOTICE_PER_RUN = 20
/** 실행 시간 예산 — 넘으면 RUNNING 으로 남기고 다음 실행에서 이어간다(라우트 maxDuration 300초). */
export const RUN_BUDGET_MS = 240_000

// 업무별 파기기 등록부 — 여기 없는 업무는 건너뛴다(no_purger). 업무를 공개·유료 전환할 때 purger 를 추가한다.
type Purger = {
  /** 메일에 쓰는 데이터 예시 */
  examples: string
  extraNote?: string
  count: (tx: Prisma.TransactionClient, spaceId: string) => Promise<PurgeCounts>
  batch: (tx: Prisma.TransactionClient, spaceId: string) => Promise<PurgeBatchResult>
  /** 접두사 전수 확인 — 찾은(그리고 삭제 시도한) 파일 수 */
  sweep: (spaceId: string) => Promise<number>
  /** 안내 메일에 넣는 파기 전 내려받기 링크 */
  exportPath?: (spaceId: string) => string
}
export const PURGERS: Record<string, Purger> = {
  recruiting: {
    examples: '공고·지원자·첨부 파일 등',
    extraNote: '공개 중인 모집 공고도 함께 내려갑니다.',
    count: countRecruiting,
    batch: purgeRecruitingBatch,
    sweep: sweepSpaceFiles,
  },
  'company-admin': {
    examples: '회사 유형·서류함 파일',
    extraNote: '파기 전 구독 관리 화면에서 서류함 전체를 내려받을 수 있습니다.',
    count: countCompanyAdmin,
    batch: purgeCompanyAdminBatch,
    sweep: sweepPurgedSpace,
    exportPath: companyExportLinkPath,
  },
}

type Inputs = {
  input: PurgeJudgeInput
  spaceName: string
  deckName: string
  owners: string[]
}

/** (공간, 업무) 한 건의 판정 입력을 DB 에서 새로 읽는다. 체험 이력이 없으면 null. */
async function loadInputs(
  db: Prisma.TransactionClient,
  spaceId: string,
  deckAppId: string,
  now: Date
): Promise<Inputs | null> {
  const access = await db.spaceDeckAccess.findUnique({
    where: { spaceId_deckAppId: { spaceId, deckAppId } },
    select: {
      trialEndsAt: true,
      space: { select: { name: true } },
      product: { select: { name: true } },
    },
  })
  if (!access?.trialEndsAt) return null
  const [entitlement, reservedCount, charges, jobs, owners] = await Promise.all([
    resolveEntitlement(spaceId, db),
    db.subscriptionItem.count({
      where: {
        type: 'DECK',
        deckAppId,
        status: { in: ['ACTIVE', 'CANCEL_AT_PERIOD_END'] },
        subscription: { spaceId },
      },
    }),
    db.billingCharge.findMany({
      where: { spaceId },
      select: { status: true, paymentKey: true, breakdown: true },
    }),
    db.openingMigrationJob.findMany({
      where: { targetSpaceId: spaceId },
      select: { status: true },
    }),
    db.spaceMember.findMany({
      where: { spaceId, role: 'OWNER' },
      select: { userId: true, user: { select: { withdrawalStatus: true } } },
    }),
  ])
  // 안내 수신·발송 완료 판정은 탈퇴 신청하지 않은 소유자 기준(탈퇴자에게는 안내하지 않는다)
  const ownerIds = owners.filter((o) => o.user.withdrawalStatus === null).map((o) => o.userId)
  // 안내는 모든 OWNER 에게 나가야 완료로 본다 — 가장 늦은 발송 시각 기준(없거나 일부 미발송이면 null).
  const logs = ownerIds.length
    ? await db.trialNoticeLog.findMany({
        where: {
          spaceId,
          deckAppId,
          kind: 'PURGE_SOON',
          trialEndsAt: access.trialEndsAt,
          userId: { in: ownerIds },
          sentAt: { not: null },
        },
        select: { userId: true, sentAt: true },
      })
    : []
  const sentByOwner = new Map(logs.map((l) => [l.userId, l.sentAt as Date]))
  const noticeSentAt =
    ownerIds.length && ownerIds.every((id) => sentByOwner.has(id))
      ? new Date(Math.max(...ownerIds.map((id) => (sentByOwner.get(id) as Date).getTime())))
      : null
  return {
    input: {
      now,
      deckAppId,
      trialEndsAt: access.trialEndsAt,
      locked: entitlement.decks[deckAppId]?.reason === 'LOCKED',
      hasPurger: deckAppId in PURGERS,
      noticeSentAt,
      hasReservedItem: reservedCount > 0,
      charges,
      migrationJobStatuses: jobs.map((j) => j.status),
      // 공동 소유 공간은 남는 소유자가 있으므로 그대로 판정 — 소유자 전원이 탈퇴 중일 때만 멈춘다.
      ownerWithdrawing: owners.length > 0 && owners.every((o) => o.user.withdrawalStatus !== null),
    },
    spaceName: access.space.name,
    deckName: access.product.name,
    owners: ownerIds,
  }
}

type Outcome = {
  spaceName: string
  deckAppId: string
  result: string
  planned?: PurgeCounts
}

export type DataPurgeOptions = {
  now?: Date
  dryRun?: boolean
  /** DATA_PURGE_NOTICE_ENABLED=1 */
  noticeEnabled?: boolean
  /** DATA_PURGE_ENABLED=1 */
  purgeEnabled?: boolean
  budgetMs?: number
}

export async function runDeckDataPurge({
  now = new Date(),
  dryRun = false,
  noticeEnabled = false,
  purgeEnabled = false,
  budgetMs = RUN_BUDGET_MS,
}: DataPurgeOptions = {}) {
  const startedMs = Date.now()
  // 후보: 체험이 끝난 지 20일 이상 지난 유료 업무(안내 시작은 종료 후 약 23일째). 정확한 판정은 아래 judge.
  const candidates = await prisma.spaceDeckAccess.findMany({
    where: {
      trialEndsAt: { not: null, lte: new Date(now.getTime() - 20 * DAY_MS) },
      exemptFlag: false,
      product: { pricingMode: 'SUBSCRIPTION' },
    },
    select: { spaceId: true, deckAppId: true },
  })

  const outcomes: Outcome[] = []
  const noticeTargets: Array<{
    spaceId: string
    deckAppId: string
    userId: string
    trialEndsAt: Date
  }> = []
  const reasonCounts: Record<string, number> = {}
  let eligible = 0
  let noticeDue = 0
  let noticeAlready = 0
  let newPending = 0

  for (const c of candidates) {
    const loaded = await loadInputs(prisma, c.spaceId, c.deckAppId, now)
    if (!loaded) continue
    const { input } = loaded
    const trialEndsAt = input.trialEndsAt as Date

    // (a) 사전 안내 대상 — 아직 안 보낸 OWNER 만
    const nj = judgeNotice(input)
    if (nj.noticeDue && !input.noticeSentAt) {
      noticeDue++
      const logged = await prisma.trialNoticeLog.findMany({
        where: { spaceId: c.spaceId, deckAppId: c.deckAppId, kind: 'PURGE_SOON', trialEndsAt },
        select: { userId: true },
      })
      const done = new Set(logged.map((l) => l.userId))
      for (const userId of loaded.owners) {
        if (done.has(userId)) noticeAlready++
        else noticeTargets.push({ spaceId: c.spaceId, deckAppId: c.deckAppId, userId, trialEndsAt })
      }
    }

    // (b) 파기 후보 판정(승인 전 단계)
    const j = judge(input)
    const result = j.eligible ? 'eligible' : j.reason
    reasonCounts[result] = (reasonCounts[result] ?? 0) + 1
    const outcome: Outcome = { spaceName: loaded.spaceName, deckAppId: c.deckAppId, result }
    if (j.eligible) {
      eligible++
      const purger = PURGERS[c.deckAppId]
      outcome.planned = await purger.count(prisma, c.spaceId)
      if (!dryRun) {
        outcome.result = await upsertPurgeRow(c.spaceId, c.deckAppId, trialEndsAt, outcome.planned)
        if (outcome.result === 'new_pending_approval') newPending++
      }
    }
    outcomes.push(outcome)
  }

  const notice = await sendNotices(noticeTargets, { now, dryRun, enabled: noticeEnabled })

  // (c) 승인된 1건 실행
  const exec =
    purgeEnabled && !dryRun
      ? await executeOne({ now, budgetMs, startedMs })
      : { ran: false as const }

  // 접수 여부가 불확실해 자동 재발송이 막힌 안내(sentAt 없는 채 하루 넘은 행) — 운영자가 확인해야 한다.
  const noticeUncertain = await prisma.trialNoticeLog.count({
    where: {
      kind: 'PURGE_SOON',
      sentAt: null,
      createdAt: { lt: new Date(now.getTime() - DAY_MS) },
    },
  })
  if (!dryRun) await notifyOps(exec, newPending, noticeUncertain)

  return {
    candidates: candidates.length,
    eligible,
    reasons: reasonCounts,
    noticeDue,
    noticeAlready,
    noticeUncertain,
    notice,
    purge: exec,
    dryRun,
    noticeEnabled,
    purgeEnabled,
    ...(dryRun && { list: outcomes.slice(0, 50) }),
  }
}

/** 운영 알림 1줄 — 파기 완료·오류·새 승인 대기·불확실 안내가 있을 때만. 이메일·사용자 id 는 싣지 않고, 실패해도 던지지 않는다. */
async function notifyOps(
  exec: Awaited<ReturnType<typeof executeOne>> | { ran: false },
  newPending: number,
  noticeUncertain: number
) {
  try {
    const lines: string[] = []
    const e = exec as { id?: string; status?: string; lastError?: string; deleted?: unknown }
    if (e.id && (e.status === 'DONE' || e.lastError)) {
      const row = await prisma.deckDataPurge.findUnique({
        where: { id: e.id },
        select: { spaceId: true, deckAppId: true },
      })
      const space =
        row &&
        (await prisma.space.findUnique({ where: { id: row.spaceId }, select: { name: true } }))
      const who = `${space?.name ?? '(삭제된 공간)'} / ${row?.deckAppId ?? '?'}`
      lines.push(
        e.status === 'DONE'
          ? `데이터 파기 완료: ${who} — ${JSON.stringify(e.deleted)}`
          : `데이터 파기 오류: ${who} — ${e.lastError}`
      )
    }
    if (newPending > 0)
      lines.push(`파기 승인 대기 ${newPending}건 생성 — purge-list 로 확인 후 purge-approve`)
    if (noticeUncertain > 0) lines.push(`파기 안내 메일 접수 불확실 ${noticeUncertain}건`)
    if (!lines.length) return
    const text = lines.join('\n')
    await sendSystemNotification({
      blocks: [{ type: 'section', text: { type: 'mrkdwn', text } }],
      text,
    })
  } catch (error) {
    console.error('[data-purge] 운영 알림 실패', error instanceof Error ? error.message : 'unknown')
  }
}

/** 후보 원장 행 생성/갱신. 반환은 결과 표시용 문자열. */
async function upsertPurgeRow(
  spaceId: string,
  deckAppId: string,
  trialEndsAt: Date,
  planned: PurgeCounts
) {
  const key = { spaceId_deckAppId_trialEndsAt: { spaceId, deckAppId, trialEndsAt } }
  const existing = await prisma.deckDataPurge.findUnique({
    where: key,
    select: { id: true, status: true },
  })
  if (!existing) {
    await prisma.deckDataPurge.create({
      data: {
        spaceId,
        deckAppId,
        trialEndsAt,
        eligibleAt: purgeEligibleAt(trialEndsAt),
        plannedCounts: planned,
      },
    })
    return 'new_pending_approval'
  }
  if (existing.status === 'PENDING_APPROVAL') {
    await prisma.deckDataPurge.update({ where: key, data: { plannedCounts: planned } })
    return 'pending_approval'
  }
  // 실행 시작 때 조건이 깨져 건너뛴 행은 다시 후보가 되면 새 승인을 받는다(이전 승인 무효).
  if (existing.status === 'SKIPPED') {
    await prisma.deckDataPurge.update({
      where: key,
      data: {
        status: 'PENDING_APPROVAL',
        plannedCounts: planned,
        approvedBy: null,
        approvedAt: null,
        skipReason: null,
      },
    })
    return 'new_pending_approval'
  }
  return existing.status.toLowerCase()
}

// ─── (a) 안내 메일 ────────────────────────────────────────────────────────────

type NoticeTarget = { spaceId: string; deckAppId: string; userId: string; trialEndsAt: Date }

async function sendNotices(
  targets: NoticeTarget[],
  { now, dryRun, enabled }: { now: Date; dryRun: boolean; enabled: boolean }
) {
  if (dryRun || !enabled) return { sent: 0, failed: 0, skipped: 0, wouldSend: targets.length }
  const batch = targets.slice(0, MAX_NOTICE_PER_RUN)
  let sent = 0
  let failed = 0
  let skipped = 0
  for (const t of batch) {
    let logId: string
    try {
      logId = (
        await prisma.trialNoticeLog.create({
          data: {
            spaceId: t.spaceId,
            deckAppId: t.deckAppId,
            kind: 'PURGE_SOON',
            trialEndsAt: t.trialEndsAt,
            userId: t.userId,
          },
          select: { id: true },
        })
      ).id
    } catch (error) {
      if (!isUniqueViolation(error)) throw error
      skipped++
      continue
    }
    const release = () =>
      prisma.trialNoticeLog.delete({ where: { id: logId } }).catch(() => undefined)
    const tag = { spaceId: t.spaceId, deckAppId: t.deckAppId }
    try {
      // 선점 직후 재판정 — 조회~발송 사이에 구독·체험 연장·청구가 있었을 수 있다.
      const fresh = await loadInputs(prisma, t.spaceId, t.deckAppId, now)
      const nj = fresh && judgeNotice(fresh.input)
      if (
        !fresh ||
        !nj?.noticeDue ||
        !fresh.owners.includes(t.userId) ||
        fresh.input.trialEndsAt?.getTime() !== t.trialEndsAt.getTime()
      ) {
        await release()
        skipped++
        continue
      }
      const owner = await prisma.user.findUnique({
        where: { id: t.userId },
        select: { email: true },
      })
      if (!owner) {
        await release()
        skipped++
        continue
      }
      const purger = PURGERS[t.deckAppId]
      const dates = noticeDates(t.trialEndsAt, now)
      let delivered: boolean
      try {
        delivered = await sendEmail({
          from: formatFrom('Workdeck'),
          to: owner.email,
          ...buildPurgeNoticeEmail({
            deckName: fresh.deckName,
            spaceName: fresh.spaceName,
            trialEndsAt: t.trialEndsAt,
            ...dates,
            dataExamples: purger.examples,
            extraNote: purger.extraNote,
            url: buildAppUrl(subscribeLinkPath(t.deckAppId, t.spaceId)),
            exportUrl: purger.exportPath && buildAppUrl(purger.exportPath(t.spaceId)),
          }),
          idempotencyKey: `purge-soon:${t.spaceId}:${t.deckAppId}:${t.trialEndsAt.toISOString()}:${t.userId}`,
        })
      } catch (error) {
        failed++
        console.error('[data-purge] 안내 발송 실패', {
          ...tag,
          error: error instanceof Error ? error.message : 'unknown',
        })
        // 확정 거절이면 다음 실행에서 재시도, 접수 여부가 불확실하면 행을 남겨 자동 재발송을 막는다.
        if (isDefiniteRejection(error)) await release()
        continue
      }
      if (!delivered) {
        failed++
        console.error('[data-purge] 안내 발송 실패', { ...tag, error: 'RESEND_API_KEY 미설정' })
        await release()
        continue
      }
      sent++
      try {
        // 발송 시각은 실행 시작 시각(now) — 실제 발송은 이보다 늦어 7일 뒤 같은 시각 cron 에서 파기가 가능해진다
        // (new Date() 면 몇 초 모자라 하루가 밀린다).
        await prisma.trialNoticeLog.update({ where: { id: logId }, data: { sentAt: now } })
      } catch (error) {
        failed++
        console.error('[data-purge] 발송 기록 실패', {
          ...tag,
          error: error instanceof Error ? error.message : 'unknown',
        })
      }
    } catch (error) {
      failed++
      console.error('[data-purge] 안내 처리 실패', {
        ...tag,
        error: error instanceof Error ? error.message : 'unknown',
      })
      await release()
    }
  }
  return { sent, failed, skipped, wouldSend: targets.length }
}

// ─── (c) 실행 ─────────────────────────────────────────────────────────────────

type Run = { id: string; spaceId: string; deckAppId: string }

/** 시작 트랜잭션: 공간 파기 잠금 → 전체 재판정 → RUNNING 또는 SKIPPED. 실행해도 되면 true. */
async function startRun(run: Run, now: Date): Promise<'running' | 'skipped'> {
  return prisma.$transaction(
    async (tx) => {
      await lockSpacePurge(tx, run.spaceId)
      const row = await tx.deckDataPurge.findUniqueOrThrow({ where: { id: run.id } })
      if (row.status !== 'APPROVED') return row.status === 'RUNNING' ? 'running' : 'skipped'
      const loaded = await loadInputs(tx, run.spaceId, run.deckAppId, now)
      const verdict = loaded
        ? judge({ ...loaded.input, approval: { status: row.status, trialEndsAt: row.trialEndsAt } })
        : ({ eligible: false, reason: 'not_locked' } as const)
      if (!verdict.eligible) {
        await tx.deckDataPurge.update({
          where: { id: run.id },
          data: { status: 'SKIPPED', skipReason: verdict.reason, finishedAt: now },
        })
        return 'skipped'
      }
      await tx.deckDataPurge.update({
        where: { id: run.id },
        data: { status: 'RUNNING', startedAt: now, lastError: null },
      })
      return 'running'
    },
    { timeout: 30_000 }
  )
}

/** APPROVED·RUNNING 원장 1건을 (재)개한다. RUNNING 은 되돌리지 않고 DONE 까지 이어간다. */
async function executeOne({
  now,
  budgetMs,
  startedMs,
}: {
  now: Date
  budgetMs: number
  startedMs: number
}) {
  const run =
    (await prisma.deckDataPurge.findFirst({
      where: { status: 'RUNNING' },
      orderBy: { startedAt: 'asc' },
      select: { id: true, spaceId: true, deckAppId: true },
    })) ??
    (await prisma.deckDataPurge.findFirst({
      where: { status: 'APPROVED' },
      orderBy: { eligibleAt: 'asc' },
      select: { id: true, spaceId: true, deckAppId: true },
    }))
  if (!run) return { ran: false as const }
  const purger = PURGERS[run.deckAppId]
  if (!purger) return { ran: false as const, id: run.id, status: 'no_purger' }

  const started = await startRun(run, now)
  if (started === 'skipped') return { ran: true as const, id: run.id, status: 'SKIPPED' }

  const fail = async (code: string) => {
    await prisma.deckDataPurge.update({ where: { id: run.id }, data: { lastError: code } })
    return { ran: true as const, id: run.id, status: 'RUNNING', lastError: code }
  }

  let batches = 0
  for (;;) {
    if (Date.now() - startedMs > budgetMs)
      return { ran: true as const, id: run.id, status: 'RUNNING', batches }
    let result: PurgeBatchResult
    try {
      result = await prisma.$transaction(
        async (tx) => {
          // 묶음마다 원장이 아직 RUNNING 인지 확인하고, 지운 건수를 같은 트랜잭션에서 누적한다(재개 안전).
          const row = await tx.deckDataPurge.findUniqueOrThrow({ where: { id: run.id } })
          if (row.status !== 'RUNNING') throw Error('NOT_RUNNING')
          const r = await purger.batch(tx, run.spaceId)
          await tx.deckDataPurge.update({
            where: { id: run.id },
            data: { deletedCounts: addCounts((row.deletedCounts ?? {}) as PurgeCounts, r.deleted) },
          })
          return r
        },
        { timeout: 60_000 }
      )
    } catch (error) {
      console.error('[data-purge] 묶음 실패', {
        id: run.id,
        error: error instanceof Error ? error.message : 'unknown',
      })
      return fail('batch_failed')
    }
    batches++
    await runLedgerRows(result.ledgerIds)
    if (result.done) break
  }

  // DB 가 비었다 — 고아 파일 전수 확인 → 원장 소진 확인 → DONE
  try {
    // 원장이 남아 있으면 sweep 하지 않는다 — 같은 경로를 매일 다시 기록하는 것을 막는다.
    const rows = await prisma.hiringFileDeletion.findMany({
      where: { spaceId: run.spaceId },
      take: 100,
    })
    for (const row of rows) await processRow(row)
    if (await prisma.hiringFileDeletion.count({ where: { spaceId: run.spaceId } }))
      return fail('ledger_pending')
    let found = await purger.sweep(run.spaceId)
    if (found) found = await purger.sweep(run.spaceId)
    if (found) return fail('files_remaining')
  } catch {
    return fail('storage_failed')
  }
  const done = await prisma.deckDataPurge.update({
    where: { id: run.id },
    data: { status: 'DONE', finishedAt: new Date(), lastError: null },
    select: { deletedCounts: true },
  })
  return { ran: true as const, id: run.id, status: 'DONE', batches, deleted: done.deletedCounts }
}
