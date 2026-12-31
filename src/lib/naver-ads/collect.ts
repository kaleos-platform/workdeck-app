/**
 * 수집 실행 (조회 전용) — 보고서 받기 · 날짜 범위 교체 적재 · 수집 일지 · /stats 대조.
 * downloadUrl 은 authtoken 이 들어 있어 저장·기록하지 않는다.
 */
import { maskSecrets } from '@/lib/agent/audit'
import {
  createStatReport,
  downloadStatReport,
  getStatReportJob,
  isNaverNoData,
  isNaverTransient,
  loadNaverCred,
  NaverApiError,
  naverRequest,
  REPORT_PENDING,
  type NaverCred,
} from '@/lib/agent/integrations/naver-searchad'
import { NAVER_ADS_DECK_ID } from '@/lib/deck-routes'
import { prisma } from '@/lib/prisma'
import { BACKFILL_CAMPAIGN_MIN_MS, enqueueNaverAdsBackfill } from './backfill'
import { ENTITY_SYNC_MIN_MS, syncNaverAdEntities } from './entities'
import {
  addDays,
  callTimeoutMs,
  dueItems,
  HEAL_DAYS,
  interleave,
  kstToday,
  parseStatsTotals,
  reconcileWarnings,
  ymdToDate,
  type CampaignTotals,
  type DueItem,
  type ReportType,
} from './plan'
import { aggregateConvRows, aggregatePerfRows } from './report-rows'

export const ITEM_MIN_MS = 75_000 // 남은 시간이 이보다 적으면 새 항목을 시작하지 않는다
export const REPORT_BUILD_TIMEOUT_MS = 60_000
export const REPORT_POLL_MS = 3_000
export const POLL_STOP_MS = 25_000 // 남은 시간이 이보다 적으면 폴링을 멈추고 작업 번호를 남긴다
export const CALL_MIN_MS = 10_000 // 남은 시간이 이보다 적으면 새 네이버 호출을 하지 않는다
export const ACCOUNT_FAIL_LIMIT = 2 // 한 실행에서 이만큼 실패한 계정·보고서 종류는 그 실행에서 뺀다
export const PREP_TOTAL_MS = 80_000 // 한 실행의 준비 단계(동기화·백필 등록) 전체 상한
export const PREP_ACCOUNT_MS = 40_000 // 계정 1개의 준비 상한
const TX_TIMEOUT_MS = 15_000 // 보고서 수천 행 적재가 기본 5초를 넘을 수 있다

export type FetchResult =
  | { status: 'OK'; rows: string[][] }
  | { status: 'NONE' }
  | { status: 'BUILDING'; reportJobId: string }

const errorText = (err: unknown) =>
  maskSecrets(err instanceof Error ? err.message : String(err)).slice(0, 500)

/** 새 작업을 만들면 폴링 전에 onJobCreated 로 번호를 알린다(호출자가 일지에 저장) */
export async function fetchReport(
  cred: NaverCred,
  customerId: string,
  reportType: ReportType,
  date: string,
  opts: {
    deadlineMs: number
    reportJobId?: string | null
    onJobCreated?: (reportJobId: string) => Promise<void>
  }
): Promise<FetchResult> {
  const { deadlineMs } = opts
  const timeout = () => {
    // 일시 오류로 올려야 작업 번호가 남아 다음 실행이 이어받는다.
    if (deadlineMs - Date.now() < CALL_MIN_MS)
      throw new NaverApiError('시간 부족', { retryable: true })
    return callTimeoutMs(deadlineMs)
  }
  const getJob = (id: string) => getStatReportJob(cred.secret, customerId, id, timeout())

  try {
    let reportJobId = opts.reportJobId ?? null
    let job: Awaited<ReturnType<typeof getJob>> | null = null
    if (reportJobId) {
      try {
        job = await getJob(reportJobId)
      } catch (err) {
        if (isNaverTransient(err) || isNaverNoData(err)) throw err
        // 작업이 없어졌다 — 새로 만든다.
      }
    }
    if (!job) {
      job = await createStatReport(cred.secret, customerId, reportType, date, timeout())
      reportJobId = String(job.reportJobId)
      await opts.onJobCreated?.(reportJobId)
    }

    const startedAt = Date.now()
    while (REPORT_PENDING.has(job.status)) {
      if (
        Date.now() - startedAt >= REPORT_BUILD_TIMEOUT_MS ||
        deadlineMs - Date.now() - REPORT_POLL_MS < POLL_STOP_MS
      )
        return { status: 'BUILDING', reportJobId: reportJobId! }
      await new Promise((r) => setTimeout(r, REPORT_POLL_MS))
      job = await getJob(reportJobId!)
    }

    if (job.status === 'NONE') return { status: 'NONE' }
    if (job.status !== 'BUILT' || !job.downloadUrl)
      throw new Error(`보고서 생성 실패: ${job.status}`)
    const rows = await downloadStatReport(cred.secret, customerId, job.downloadUrl, timeout())
    return rows.length ? { status: 'OK', rows } : { status: 'NONE' }
  } catch (err) {
    if (isNaverNoData(err)) return { status: 'NONE' }
    throw err
  }
}

export type IngestOutcome = 'OK' | 'NONE' | 'FAILED' | 'BUILDING'

export async function collectItem(
  spaceId: string,
  cred: NaverCred,
  item: DueItem,
  opts: { now: Date; deadlineMs: number }
): Promise<IngestOutcome> {
  const { now, deadlineMs } = opts
  const { customerId, reportType } = item
  const date = ymdToDate(item.date)
  const where = {
    spaceId_customerId_date_reportType: { spaceId, customerId, date, reportType },
  }
  type LogData = Omit<
    Parameters<typeof prisma.naverAdCollectionLog.upsert>[0]['update'],
    'spaceId' | 'customerId' | 'date' | 'reportType' | 'space'
  >
  const writeLog = (
    data: LogData,
    status: 'PENDING' | 'OK' | 'NONE' | 'FAILED',
    db: Pick<typeof prisma, 'naverAdCollectionLog'> = prisma
  ) =>
    db.naverAdCollectionLog.upsert({
      where,
      create: { spaceId, customerId, date, reportType, status, ...(data as object) },
      update: data,
    })

  let outcome: 'OK' | 'NONE'
  let keptWarning: string | null = null
  try {
    const log = await prisma.naverAdCollectionLog.findUnique({ where })
    const result = await fetchReport(cred, customerId, reportType, item.date, {
      deadlineMs,
      reportJobId: log?.reportJobId,
      // 다른 칸은 그대로 두고 번호만 저장한다.
      onJobCreated: async (reportJobId) => {
        await writeLog({ reportJobId }, 'PENDING')
      },
    })

    if (result.status === 'BUILDING') {
      await writeLog(
        { status: 'PENDING', reportJobId: result.reportJobId, fetchedAt: now },
        'PENDING'
      )
      return 'BUILDING'
    }

    if (result.status === 'NONE' && log && log.rowCount > 0) {
      keptWarning = '재수집 결과가 NONE — 이전 행 유지'
      await writeLog(
        { status: 'OK', warning: keptWarning, error: null, reportJobId: null, fetchedAt: now },
        'OK'
      )
      outcome = 'OK'
    } else {
      const rows = result.status === 'OK' ? result.rows : []
      outcome = result.status
      const done = {
        status: outcome,
        rowCount: rows.length,
        error: null,
        warning: null,
        reportJobId: null,
        fetchedAt: now,
        lastOkAt: now,
      }
      const scope = { spaceId, customerId, date }
      // 범위를 지우는 키와 같은 계정·날짜로 넣는다.
      const owned = <T>(r: T) => ({ ...r, ...scope })

      if (reportType === 'SHOPPINGKEYWORD_DETAIL') {
        const data = aggregatePerfRows(rows).map(owned)
        await prisma.$transaction(
          async (tx) => {
            await tx.naverAdSearchTermDaily.deleteMany({ where: scope })
            if (data.length) await tx.naverAdSearchTermDaily.createMany({ data })
            await writeLog(done, outcome, tx)
          },
          { timeout: TX_TIMEOUT_MS }
        )
      } else {
        const data = aggregateConvRows(rows, reportType).map((r) => ({ ...owned(r), reportType }))
        await prisma.$transaction(
          async (tx) => {
            await tx.naverAdConversionDaily.deleteMany({ where: { ...scope, reportType } })
            if (data.length) await tx.naverAdConversionDaily.createMany({ data })
            await writeLog(done, outcome, tx)
          },
          { timeout: TX_TIMEOUT_MS }
        )
      }
    }
  } catch (err) {
    // 행·rowCount·lastOkAt 은 그대로. 일시 오류면 작업 번호도 남겨 다음 시도가 이어받는다.
    await writeLog(
      {
        status: 'FAILED',
        error: errorText(err),
        fetchedAt: now,
        ...(isNaverTransient(err) ? {} : { reportJobId: null }),
      },
      'FAILED'
    ).catch(() => undefined) // DB 장애로 일지도 못 쓰면 결과만 FAILED
    return 'FAILED'
  }

  if (reportType !== 'SHOPPINGKEYWORD_CONVERSION_DETAIL') {
    // 대조는 상태를 바꾸지 않는다.
    const warnings = await reconcile(spaceId, cred, item, deadlineMs).catch((err) => [
      `/stats 대조 실패: ${errorText(err)}`,
    ])
    if (warnings.length) {
      const warning = [...(keptWarning ? [keptWarning] : []), ...warnings].join('; ').slice(0, 500)
      await writeLog({ warning }, outcome).catch(() => undefined)
    }
  }
  return outcome
}

/** 적재 합계와 /stats 캠페인 합계를 비교한 경고 목록. 노출은 보고서와 /stats 가 소폭 달라 비교하지 않는다 */
async function reconcile(
  spaceId: string,
  cred: NaverCred,
  item: DueItem,
  deadlineMs: number
): Promise<string[]> {
  const { customerId } = item
  const check = item.reportType === 'SHOPPINGKEYWORD_DETAIL' ? 'perf' : 'purchase'
  // ponytail: 캠페인 100개 초과 계정은 앞 100개만 대조 — 넘으면 나눠 호출
  const campaigns = await prisma.naverAdEntity.findMany({
    where: {
      spaceId,
      customerId,
      type: 'CAMPAIGN',
      ...(check === 'perf' ? { campaignType: 'SHOPPING' } : {}),
    },
    select: { entityId: true },
    orderBy: { entityId: 'asc' },
    take: 100,
  })
  if (!campaigns.length) return ['캠페인 메타데이터 없음 — 대조 생략']
  if (deadlineMs - Date.now() < CALL_MIN_MS) return ['시간 부족 — 대조 생략']

  const res = await naverRequest(cred.secret, customerId, 'GET', '/stats', {
    query: {
      ids: campaigns.map((c) => c.entityId).join(','),
      fields: JSON.stringify(['clkCnt', 'salesAmt', 'purchaseCcnt', 'purchaseConvAmt']),
      timeRange: JSON.stringify({ since: item.date, until: item.date }),
    },
    timeoutMs: callTimeoutMs(deadlineMs),
  })

  const where = { spaceId, customerId, date: ymdToDate(item.date) }
  const zero = { clicks: 0, cost: 0, purchaseCount: 0, purchaseAmount: 0 }
  let stored: CampaignTotals[]
  if (check === 'perf') {
    const rows = await prisma.naverAdSearchTermDaily.groupBy({
      by: ['campaignId'],
      where,
      _sum: { clicks: true, cost: true },
    })
    stored = rows.map((r) => ({
      ...zero,
      campaignId: r.campaignId,
      clicks: r._sum.clicks ?? 0,
      cost: r._sum.cost ?? 0,
    }))
  } else {
    // 검색어 전환과 합치면 이중 집계 — AD_CONVERSION 만.
    const rows = await prisma.naverAdConversionDaily.groupBy({
      by: ['campaignId'],
      where: { ...where, reportType: 'AD_CONVERSION', convType: 'purchase' },
      _sum: { convCount: true, convAmount: true },
    })
    stored = rows.map((r) => ({
      ...zero,
      campaignId: r.campaignId,
      purchaseCount: r._sum.convCount ?? 0,
      purchaseAmount: r._sum.convAmount ?? 0,
    }))
  }
  return reconcileWarnings(parseStatsTotals(res), stored, check)
}

type Target = { spaceId: string; cred: NaverCred; customerIds: string[] }
type Skipped = { spaceId: string; reason: string }

/** 수집 대상 Space 와 계정: naver-ads DeckInstance 가 켜져 있고 naver-searchad 자격증명이 있는 Space */
export async function loadTargets(
  audit: string[]
): Promise<{ targets: Target[]; skipped: Skipped[] }> {
  const instances = await prisma.deckInstance.findMany({
    where: { deckAppId: NAVER_ADS_DECK_ID, isActive: true },
    select: { spaceId: true },
    orderBy: { spaceId: 'asc' },
  })
  const targets: Target[] = []
  const skipped: Skipped[] = []
  for (const { spaceId } of instances) {
    try {
      const cred = await loadNaverCred(spaceId, audit)
      targets.push({
        spaceId,
        cred,
        customerIds: [...new Set(Object.values(cred.config.customers))],
      })
    } catch (err) {
      skipped.push({ spaceId, reason: errorText(err) })
    }
  }
  return { targets, skipped }
}

export async function runNaverAdsCollect(opts: { now?: Date; deadlineMs: number }) {
  const { now = new Date(), deadlineMs } = opts
  const runStart = Date.now()
  const decryptedCredentialIds: string[] = []
  const { targets, skipped } = await loadTargets(decryptedCredentialIds)
  const entitySync: Record<string, unknown>[] = []
  const backfill: Record<string, unknown>[] = []
  const queues: { spaceId: string; cred: NaverCred; item: DueItem }[][] = []
  // 일지 조회 시작일 = 어제 - (HEAL_DAYS - 1)
  const windowStart = ymdToDate(addDays(kstToday(now), -HEAL_DAYS))

  for (const { spaceId, cred, customerIds } of targets) {
    for (const customerId of customerIds) {
      const prepDeadline = Math.min(
        deadlineMs,
        runStart + PREP_TOTAL_MS,
        Date.now() + PREP_ACCOUNT_MS
      )
      const who = { spaceId, customerId }

      // 백필이 먼저 — 보관 기간이 지나면 되돌릴 수 없고, 동기화는 느리면 시간을 다 먹는다.
      try {
        const state = await prisma.naverAdAccountState.findUnique({
          where: { spaceId_customerId: who },
        })
        if (!state?.backfillDoneAt && prepDeadline - Date.now() >= BACKFILL_CAMPAIGN_MIN_MS) {
          const r = await enqueueNaverAdsBackfill({
            ...who,
            cred,
            now,
            deadlineMs: prepDeadline,
          })
          backfill.push({ ...who, ...r })
        }
      } catch (err) {
        backfill.push({ ...who, error: errorText(err) })
      }

      try {
        if (prepDeadline - Date.now() >= ENTITY_SYNC_MIN_MS) {
          const r = await syncNaverAdEntities(spaceId, cred, customerId, {
            now,
            deadlineMs: prepDeadline,
          })
          entitySync.push({ ...who, ...r })
        }
      } catch (err) {
        entitySync.push({ ...who, error: errorText(err) })
      }

      try {
        const logs = await prisma.naverAdCollectionLog.findMany({
          where: {
            ...who,
            OR: [{ date: { gte: windowStart } }, { status: { in: ['PENDING', 'FAILED'] } }],
          },
          select: { customerId: true, date: true, reportType: true, status: true, fetchedAt: true },
        })
        const items = dueItems(
          now,
          [customerId],
          logs.map((l) => ({ ...l, date: l.date.toISOString().slice(0, 10) }))
        )
        queues.push(items.map((item) => ({ spaceId, cred, item })))
      } catch (err) {
        skipped.push({ spaceId, reason: errorText(err) })
      }
    }
  }

  const queue = interleave(queues)
  const count: Record<IngestOutcome, number> = { OK: 0, NONE: 0, FAILED: 0, BUILDING: 0 }
  const failures = new Map<string, number>()
  let processed = 0

  for (const { spaceId, cred, item } of queue) {
    if (deadlineMs - Date.now() < ITEM_MIN_MS) break
    const key = `${spaceId}|${item.customerId}|${item.reportType}`
    const failed = failures.get(key) ?? 0
    if (failed >= ACCOUNT_FAIL_LIMIT) continue
    processed++
    const outcome = await collectItem(spaceId, cred, item, { now, deadlineMs }).catch(
      (): IngestOutcome => 'FAILED'
    )
    count[outcome]++
    if (outcome === 'FAILED') failures.set(key, failed + 1)
  }

  return {
    targets: targets.length,
    processed,
    ok: count.OK,
    none: count.NONE,
    failed: count.FAILED,
    building: count.BUILDING,
    remaining: queue.length - processed,
    skipped,
    entitySync,
    backfill,
    decryptedCredentialIds,
  }
}
