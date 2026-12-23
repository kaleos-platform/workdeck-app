/**
 * 채널 주문 관측의 실행 제어 — lease(조건부 쓰기)·operation 기록·커서(finish 에서만 전진)·조회 창 계산.
 * 채널당 동시 실행 금지: observeLease 를 raw SQL 조건부 UPDATE 로 잡고, ingest/finish 는 같은 설정 행을
 * FOR UPDATE 로 잠근 트랜잭션 안에서 lease 소유·미만료를 확인한다.
 */
import crypto from 'node:crypto'
import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import {
  ADAPTER_WINDOW,
  BACKFILL_DAYS,
  ChannelOrderError,
  LEASE_MS,
  OBSERVE_MAX_WINDOWS,
  REFRESH_CANCEL_MARK,
  REFRESH_DAYS,
  REFRESH_MAX_ORDERS,
  REFRESH_MIN_AGE_DAYS,
  REFRESH_RECENT_DAYS,
  REFRESH_VANISH_COOLDOWN_MS,
  SCAN_DAYS,
  kstMidnight,
  toErrorCode,
  type Adapter,
  type ObserveCursor,
  type ObserveLease,
} from './types'

export type Tx = Prisma.TransactionClient
export type Window = { from: Date; to: Date }

/** 조회 창 목록. 커서가 없으면 14일 전부터, 있으면 커서−겹침부터 now 까지 채널 한도로 쪼갠다. */
export function planWindows(
  adapter: Adapter,
  cursor: ObserveCursor | null,
  now: Date,
  maxWindows = Infinity
): Window[] {
  const { windowMs, overlapMs } = ADAPTER_WINDOW[adapter]
  const start = cursor
    ? Date.parse(cursor.at) - overlapMs
    : now.getTime() - BACKFILL_DAYS * 86_400_000
  const out: Window[] = []
  for (let t = start; t < now.getTime() && out.length < maxWindows; t += windowMs) {
    out.push({ from: new Date(t), to: new Date(Math.min(t + windowMs, now.getTime())) })
  }
  return out
}

const DAY = 86_400_000

/**
 * 전수 조회 창 — KST 자정에 맞춘 일자 단위, 겹침 없음. 첫 창은 KST 자정 기준 7일 전 00:00, 마지막 창은 now 까지.
 * 창의 to 는 그 날 마지막 ms 라 kstDay(from)==kstDay(to) 이다(일자 단위 API 의 end_date 가 다음 날로 넘어가지 않는다).
 */
export function scanWindows(now: Date): Window[] {
  const out: Window[] = []
  for (let t = kstMidnight(now) - SCAN_DAYS * DAY; t <= now.getTime(); t += DAY) {
    out.push({ from: new Date(t), to: new Date(Math.min(t + DAY - 1, now.getTime())) })
  }
  return out
}

/** 15분 넘게 STARTED 인 operation 을 FAILED(timeout)로 정리한다. */
export async function cleanupStaleOperations(now: Date): Promise<number> {
  const r = await prisma.pipelineOperation.updateMany({
    where: {
      kind: { in: ['OBSERVE', 'FULL_SCAN', 'REFRESH'] },
      status: 'STARTED',
      startedAt: { lt: new Date(now.getTime() - LEASE_MS) },
    },
    data: { status: 'FAILED', error: 'timeout', finishedAt: now },
  })
  return r.count
}

const asCursor = (v: unknown): ObserveCursor | null => {
  const c = v as Partial<ObserveCursor> | null
  return c && typeof c.at === 'string' ? { at: c.at, catchingUp: Boolean(c.catchingUp) } : null
}

export type StartedObserve = {
  operationId: string
  spaceId: string
  channelId: string
  adapter: Adapter
  storeKey: string | null
  cursor: ObserveCursor | null
  /** 서버가 계획한 조회 창 — 워커·어댑터는 이것만 읽는다. */
  windows: Window[]
}

/** observeEnabled 채널의 observeLease 를 조건부로 잡는다(OBSERVE·REFRESH 공용). 이미 실행 중이면 busy. */
async function takeLease(channelId: string, now: Date) {
  await cleanupStaleOperations(now)
  const setting = await prisma.channelFulfillmentSetting.findUnique({ where: { channelId } })
  if (!setting || !setting.observeEnabled) {
    throw new ChannelOrderError('not_found', '주문 관측이 켜져 있지 않습니다')
  }
  const operationId = crypto.randomUUID()
  const lease: ObserveLease = { operationId, until: now.getTime() + LEASE_MS }
  const got = await prisma.$executeRaw`
    UPDATE "ChannelFulfillmentSetting"
    SET "observeLease" = ${JSON.stringify(lease)}::jsonb
    WHERE "channelId" = ${channelId} AND "observeEnabled" = true
      AND "adapter" = ${setting.adapter} AND "storeKey" IS NOT DISTINCT FROM ${setting.storeKey}
      AND ("observeLease" IS NULL OR ("observeLease"->>'until')::bigint <= ${now.getTime()})`
  if (got !== 1) throw new ChannelOrderError('busy', '이미 실행 중입니다')
  return { setting, operationId }
}

/** lease 를 잡고 OBSERVE operation 을 만든다. */
export async function startObserve(channelId: string, now: Date): Promise<StartedObserve> {
  const { setting, operationId } = await takeLease(channelId, now)
  const cursor = asCursor(setting.observeCursor)
  const windows = planWindows(setting.adapter as Adapter, cursor, now, OBSERVE_MAX_WINDOWS)
  try {
    await prisma.pipelineOperation.create({
      data: {
        id: operationId,
        spaceId: setting.spaceId,
        channelId,
        kind: 'OBSERVE',
        startedAt: now,
        plannedFrom: windows[0]?.from ?? null,
        plannedThrough: windows.at(-1)?.to ?? null,
        minCalls: 1,
      },
    })
  } catch (err) {
    await releaseLease(channelId, operationId)
    throw err
  }
  return {
    operationId,
    spaceId: setting.spaceId,
    channelId,
    adapter: setting.adapter as Adapter,
    storeKey: setting.storeKey,
    cursor,
    windows,
  }
}

async function releaseLease(channelId: string, operationId: string) {
  await prisma.$executeRaw`
    UPDATE "ChannelFulfillmentSetting" SET "observeLease" = NULL
    WHERE "channelId" = ${channelId} AND "observeLease"->>'operationId' = ${operationId}`
}

/** 설정 행을 잠그고 operation 이 현재 유효한 lease 소유자인지 본다(트랜잭션 안). */
export async function lockLease(tx: Tx, channelId: string, operationId: string, now: Date) {
  const rows = await tx.$queryRaw<
    Array<{ observeLease: ObserveLease | null; observeCursor: unknown }>
  >`SELECT "observeLease", "observeCursor" FROM "ChannelFulfillmentSetting"
    WHERE "channelId" = ${channelId} FOR UPDATE`
  const row = rows[0]
  const lease = row?.observeLease
  const owned = Boolean(
    lease && lease.operationId === operationId && Number(lease.until) > now.getTime()
  )
  return { owned, cursor: asCursor(row?.observeCursor) }
}

export type FinishObserveInput = {
  operationId: string
  success: boolean
  /** 워커가 신고한 조회 끝 시각 — 서버가 start 에서 계획한 끝(plannedThrough)과 같아야 인정한다. */
  through?: string
  pagesRequested?: number
  pagesIngested?: number
  rows?: number
  errorCode?: string
}

/**
 * 커서는 여기서만 전진한다: 전체 성공 + 현재 lease 소유자 + 서버 계획과 일치 + 서버가 받은 ingest 호출 충분.
 * 아니면 커서는 그대로이고 operation 은 FAILED. accepted=false 는 오래된/중복 finish 거부.
 * op 상태 확인은 설정 행 잠금(lockLease) 뒤에 하고, 상태 변경은 status='STARTED' 조건부 —
 * 동시 finish 두 번이어도 하나만 성공하고 SUCCEEDED 는 덮어쓰이지 않는다.
 */
export async function finishObserve(
  input: FinishObserveInput,
  now: Date
): Promise<{ accepted: boolean; status: 'SUCCEEDED' | 'FAILED'; cursor?: ObserveCursor }> {
  return prisma.$transaction(
    async (tx) => {
      const found = await tx.pipelineOperation.findUnique({ where: { id: input.operationId } })
      if (!found || found.kind !== 'OBSERVE' || !found.channelId) {
        throw new ChannelOrderError('not_found', 'operation 을 찾을 수 없습니다')
      }
      const channelId = found.channelId
      const { owned, cursor } = await lockLease(tx, channelId, found.id, now)
      // 잠금을 얻은 뒤의 최신 상태 — 먼저 끝난 finish 가 있으면 거부.
      const op = await tx.pipelineOperation.findUniqueOrThrow({ where: { id: found.id } })
      if (op.status !== 'STARTED') return { accepted: false, status: 'FAILED' as const }
      const setting = await tx.channelFulfillmentSetting.findUniqueOrThrow({ where: { channelId } })
      const through = input.through ? Date.parse(input.through) : NaN
      const planned = op.plannedThrough?.getTime()
      const planOk = planned !== undefined && through === planned
      const callsOk = op.ingestCalls >= Math.max(op.minCalls, input.pagesIngested ?? 0)
      const complete =
        input.success &&
        input.pagesRequested !== undefined &&
        input.pagesRequested === input.pagesIngested &&
        planOk &&
        callsOk &&
        (!cursor || through >= Date.parse(cursor.at))
      const counts = {
        pagesRequested: input.pagesRequested ?? null,
        pagesIngested: input.pagesIngested ?? null,
        rows: input.rows ?? null,
        ingestCalls: op.ingestCalls,
        ingestRows: op.ingestRows,
      }
      const close = async (data: Prisma.PipelineOperationUpdateManyMutationInput) =>
        (
          await tx.pipelineOperation.updateMany({
            where: { id: op.id, status: 'STARTED' },
            data: { ...data, counts, finishedAt: now },
          })
        ).count === 1
      if (!owned) {
        await close({ status: 'FAILED', error: 'lease_lost' })
        return { accepted: false, status: 'FAILED' as const }
      }
      if (!complete) {
        const error = !input.success
          ? toErrorCode(input.errorCode)
          : !planOk
            ? 'plan_mismatch'
            : !callsOk
              ? 'ingest_missing'
              : 'structure_invalid'
        if (!(await close({ status: 'FAILED', error }))) {
          return { accepted: false, status: 'FAILED' as const }
        }
        await tx.channelFulfillmentSetting.update({
          where: { channelId },
          data: { observeLease: Prisma.DbNull },
        })
        return { accepted: true, status: 'FAILED' as const }
      }
      if (!(await close({ status: 'SUCCEEDED' }))) {
        return { accepted: false, status: 'FAILED' as const }
      }
      const { windowMs } = ADAPTER_WINDOW[setting.adapter as Adapter]
      const next: ObserveCursor = {
        at: new Date(through).toISOString(),
        catchingUp: through < now.getTime() - windowMs,
      }
      await tx.channelFulfillmentSetting.update({
        where: { channelId },
        data: { observeCursor: next, observeLease: Prisma.DbNull },
      })
      return { accepted: true, status: 'SUCCEEDED' as const, cursor: next }
    },
    { timeout: 20_000 }
  )
}

// ─── 일일 전수 조회 ───────────────────────────────────────────────────────────

/** ponytail: 채널당 STARTED FULL_SCAN 존재 확인은 조건부 쓰기가 아니라 조회 — 겹쳐 시작되어도 대사는 최신 SUCCEEDED 하나만 본다. */
export async function startFullScan(channelId: string, now: Date) {
  await cleanupStaleOperations(now)
  const setting = await prisma.channelFulfillmentSetting.findUnique({ where: { channelId } })
  if (!setting || !setting.observeEnabled) {
    throw new ChannelOrderError('not_found', '주문 관측이 켜져 있지 않습니다')
  }
  const running = await prisma.pipelineOperation.findFirst({
    where: { channelId, kind: 'FULL_SCAN', status: 'STARTED' },
    select: { id: true },
  })
  if (running) throw new ChannelOrderError('busy', '이미 전수 조회 중입니다')
  const windows = scanWindows(now)
  const op = await prisma.pipelineOperation.create({
    data: {
      spaceId: setting.spaceId,
      channelId,
      kind: 'FULL_SCAN',
      startedAt: now,
      plannedFrom: windows[0].from,
      plannedThrough: now,
      minCalls: windows.length, // 일자 창마다 적어도 1번은 ingest 해야 한다
    },
  })
  // 읽은 뒤 설정(몰)이 바뀌었으면 PUT 의 STARTED 종료를 놓쳤을 수 있다 — 여기서 닫는다.
  const now2 = await prisma.channelFulfillmentSetting.findUnique({ where: { channelId } })
  if (
    !now2?.observeEnabled ||
    now2.adapter !== setting.adapter ||
    now2.storeKey !== setting.storeKey
  ) {
    await prisma.pipelineOperation.update({
      where: { id: op.id },
      data: { status: 'FAILED', error: 'setting_changed', finishedAt: new Date() },
    })
    throw new ChannelOrderError('busy', '설정이 바뀌어 전수 조회를 다시 시작합니다')
  }
  return {
    operationId: op.id,
    spaceId: setting.spaceId,
    adapter: setting.adapter as Adapter,
    storeKey: setting.storeKey,
    windows,
  }
}

export type FinishScanInput = {
  operationId: string
  success: boolean
  /** 워커 신고값 — periodTo 는 서버 계획 끝과 같아야 한다. periodFrom 은 기록에 쓰지 않는다(서버 저장값 사용). */
  periodFrom: string
  periodTo: string
  pagesRequested: number
  pagesReceived: number
  /** 응답에 data/contents(orders) 구조가 모두 있었는지 */
  structureOk: boolean
  errorCode?: string
}

export async function finishFullScan(
  input: FinishScanInput,
  now: Date
): Promise<{ accepted: boolean; status: 'SUCCEEDED' | 'PARTIAL' | 'FAILED' }> {
  const op = await prisma.pipelineOperation.findUnique({ where: { id: input.operationId } })
  if (!op || op.kind !== 'FULL_SCAN') {
    throw new ChannelOrderError('not_found', 'operation 을 찾을 수 없습니다')
  }
  if (op.status !== 'STARTED' || op.startedAt.getTime() < now.getTime() - LEASE_MS) {
    return { accepted: false, status: 'FAILED' }
  }
  const rows = await prisma.channelOrderScanLine.count({ where: { operationId: op.id } })
  const planOk =
    op.plannedThrough !== null && Date.parse(input.periodTo) === op.plannedThrough.getTime()
  const callsOk = op.ingestCalls >= Math.max(op.minCalls, input.pagesReceived)
  const complete =
    input.success &&
    input.structureOk &&
    input.pagesRequested === input.pagesReceived &&
    planOk &&
    callsOk
  const status = complete ? 'SUCCEEDED' : input.pagesReceived > 0 ? 'PARTIAL' : 'FAILED'
  const error = complete
    ? null
    : !input.structureOk
      ? 'structure_invalid'
      : !input.success
        ? toErrorCode(input.errorCode)
        : !planOk
          ? 'plan_mismatch'
          : !callsOk
            ? 'ingest_missing'
            : toErrorCode(input.errorCode)
  const r = await prisma.pipelineOperation.updateMany({
    where: { id: op.id, status: 'STARTED' },
    data: {
      status,
      error,
      counts: {
        // 기간은 워커 신고값이 아니라 서버가 start 에서 저장한 계획값
        periodFrom: op.plannedFrom?.toISOString() ?? null,
        periodTo: op.plannedThrough?.toISOString() ?? null,
        pagesRequested: input.pagesRequested,
        pagesReceived: input.pagesReceived,
        structureOk: input.structureOk,
        rows,
        ingestCalls: op.ingestCalls,
        ingestRows: op.ingestRows,
      },
      finishedAt: now,
    },
  })
  return r.count === 1 ? { accepted: true, status } : { accepted: false, status: 'FAILED' }
}

/** 14일 지난 전수 조회 행 삭제. */
export async function purgeOldScanLines(now: Date): Promise<number> {
  const r = await prisma.channelOrderScanLine.deleteMany({
    where: { operation: { startedAt: { lt: new Date(now.getTime() - 14 * 86_400_000) } } },
  })
  return r.count
}

// ─── 미종결 재조회(REFRESH) ──────────────────────────────────────────────────

/** 미종결 = 발송일·송장 없음 + 취소 아님(normalize.isCancelled 와 같은 규칙). claimStatus null 은 따로 포함(NOT ILIKE 가 null 이면 빠지는 함정). */
const unresolvedWhere = {
  dispatchedAt: null,
  trackingNumber: null,
  NOT: { channelStatus: { contains: 'CANCEL', mode: 'insensitive' } },
  OR: [
    { claimStatus: null },
    { NOT: { claimStatus: { contains: 'CANCEL', mode: 'insensitive' } } },
  ],
} satisfies Prisma.ChannelOrderLineWhereInput

export type RefreshLine = { externalOrderId: string; paidAt: Date; lastSeenAt: Date }
/** 마지막 성공 OBSERVE 가 읽은 기간(from~to)과 시작 시각(since). 이 기간 안 줄이 since 이후 안 보였으면 "사라진" 줄. */
export type VanishCheck = { from: Date; to: Date; since: Date }

/**
 * REFRESH 대상 주문 선별(미종결 줄만 넘어온다고 가정). 포함: 결제 3~90일, 또는 결제 3일 미만이지만 관측 창 안인데
 * 마지막 성공 OBSERVE 시작 이후 못 보고 최근 4시간 안에 재조회도 안 한 줄(vanish). 정렬: 사라진 줄 → 30일 이내 → 30~90일,
 * 같은 구간은 lastSeenAt 오래된 순. 상한 REFRESH_MAX_ORDERS.
 */
export function pickRefreshOrders(
  lines: RefreshLine[],
  now: Date,
  vanish: VanishCheck | null
): { orderId: string; paidAt: Date; vanished: boolean }[] {
  const t = now.getTime()
  const aged = (l: RefreshLine) =>
    l.paidAt.getTime() < t - REFRESH_MIN_AGE_DAYS * DAY &&
    l.paidAt.getTime() >= t - REFRESH_DAYS * DAY
  const vanished = (l: RefreshLine) =>
    vanish !== null &&
    l.paidAt.getTime() >= t - REFRESH_MIN_AGE_DAYS * DAY &&
    l.paidAt >= vanish.from &&
    l.paidAt <= vanish.to &&
    l.lastSeenAt < vanish.since &&
    l.lastSeenAt.getTime() < t - REFRESH_VANISH_COOLDOWN_MS
  const byOrder = new Map<string, { paidAt: Date; vanished: boolean }>()
  for (const l of [...lines].sort((a, b) => a.lastSeenAt.getTime() - b.lastSeenAt.getTime())) {
    const v = vanished(l)
    if (!v && !aged(l)) continue
    const cur = byOrder.get(l.externalOrderId)
    if (!cur) byOrder.set(l.externalOrderId, { paidAt: l.paidAt, vanished: v })
    else if (v) cur.vanished = true
  }
  const rank = (o: { paidAt: Date; vanished: boolean }) =>
    o.vanished ? 0 : o.paidAt.getTime() >= t - REFRESH_RECENT_DAYS * DAY ? 1 : 2
  return [...byOrder.entries()]
    .map(([orderId, o]) => ({ orderId, ...o }))
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, REFRESH_MAX_ORDERS)
}

export type StartedRefresh = {
  operationId: string
  spaceId: string
  adapter: Adapter
  storeKey: string | null
  /** 다시 읽을 주문번호(최대 REFRESH_MAX_ORDERS) — 관측이 가장 오래 못 본 것부터 */
  orders: string[]
  /** 대상 주문 결제일의 KST 일자 창(카페24 목록 재조회용) */
  windows: Window[]
}

/**
 * 결제 후 3~90일 미종결 관측 줄의 주문을 골라 REFRESH operation 을 만든다(observeLease 공유 — 증분과 동시 쓰기 금지).
 * 커서·전수 조회는 건드리지 않는다. 대상 목록은 counts.orders 에 남겨 finish 의 취소 신고를 검증한다.
 */
export async function startRefresh(channelId: string, now: Date): Promise<StartedRefresh> {
  const { setting, operationId } = await takeLease(channelId, now)
  try {
    // 쿠팡만: 마지막 성공 OBSERVE 가 읽었어야 할 창에서 안 보인 줄(결제 3일 안)도 대상 — 상태가 바뀌어 목록에서 빠진 주문.
    const lastObserve =
      setting.adapter === 'coupang'
        ? await prisma.pipelineOperation.findFirst({
            where: { channelId, kind: 'OBSERVE', status: 'SUCCEEDED' },
            orderBy: { startedAt: 'desc' },
            select: { startedAt: true, plannedFrom: true, plannedThrough: true },
          })
        : null
    const vanish: VanishCheck | null =
      lastObserve?.plannedFrom && lastObserve.plannedThrough
        ? {
            from: lastObserve.plannedFrom,
            to: lastObserve.plannedThrough,
            since: lastObserve.startedAt,
          }
        : null
    const lines = await prisma.channelOrderLine.findMany({
      where: {
        channelId,
        paidAt: { gte: new Date(now.getTime() - REFRESH_DAYS * DAY) },
        ...unresolvedWhere,
      },
      select: { externalOrderId: true, paidAt: true, lastSeenAt: true },
    })
    const picked = pickRefreshOrders(lines, now, vanish)
    const orders = picked.map((o) => o.orderId)
    const days = [...new Set(picked.map((o) => kstMidnight(o.paidAt)))].sort((a, b) => a - b)
    const windows = days.map((t) => ({ from: new Date(t), to: new Date(t + DAY - 1) }))
    await prisma.pipelineOperation.create({
      data: {
        id: operationId,
        spaceId: setting.spaceId,
        channelId,
        kind: 'REFRESH',
        startedAt: now,
        counts: {
          orders,
          totalOrders: new Set(lines.map((l) => l.externalOrderId)).size,
          vanishedOrders: picked.filter((o) => o.vanished).length,
        },
      },
    })
    return {
      operationId,
      spaceId: setting.spaceId,
      adapter: setting.adapter as Adapter,
      storeKey: setting.storeKey,
      orders,
      windows,
    }
  } catch (err) {
    await releaseLease(channelId, operationId)
    throw err
  }
}

export type FinishRefreshInput = {
  operationId: string
  success: boolean
  /** 쿠팡 단건 재조회가 400 「취소 또는 반품」으로 거부한 주문번호 — 계획 목록에 있는 것만 반영 */
  cancelledOrderIds?: string[]
  /** 건너뛴(구조 이상·404 등) 주문 수 */
  failedOrders?: number
  errorCode?: string
}

/**
 * REFRESH 마감 — 커서는 읽지도 쓰지도 않는다. 취소 신고는 success 여부와 무관하게(주문 단위 증거) 그 주문의
 * 미종결 줄에만 REFRESH_CANCEL_MARK 를 단다(rawHash '' — 다음 실데이터 적재가 반드시 덮는다).
 */
export async function finishRefresh(
  input: FinishRefreshInput,
  now: Date
): Promise<{ accepted: boolean; status: 'SUCCEEDED' | 'FAILED'; cancelled?: number }> {
  return prisma.$transaction(
    async (tx) => {
      const found = await tx.pipelineOperation.findUnique({ where: { id: input.operationId } })
      if (!found || found.kind !== 'REFRESH' || !found.channelId) {
        throw new ChannelOrderError('not_found', 'operation 을 찾을 수 없습니다')
      }
      const channelId = found.channelId
      const { owned } = await lockLease(tx, channelId, found.id, now)
      const op = await tx.pipelineOperation.findUniqueOrThrow({ where: { id: found.id } })
      if (op.status !== 'STARTED') return { accepted: false, status: 'FAILED' as const }
      const planned = new Set(((op.counts as { orders?: string[] }).orders ?? []).map(String))
      const ids = [...new Set(input.cancelledOrderIds ?? [])].filter((id) => planned.has(id))
      const status = owned && input.success ? ('SUCCEEDED' as const) : ('FAILED' as const)
      const closed = await tx.pipelineOperation.updateMany({
        where: { id: op.id, status: 'STARTED' },
        data: {
          status,
          error:
            status === 'SUCCEEDED' ? null : owned ? toErrorCode(input.errorCode) : 'lease_lost',
          counts: {
            ...(op.counts as object),
            cancelledOrderIds: owned ? ids : [],
            failedOrders: input.failedOrders ?? 0,
            ingestCalls: op.ingestCalls,
            ingestRows: op.ingestRows,
          },
          finishedAt: now,
        },
      })
      if (closed.count !== 1 || !owned) return { accepted: false, status: 'FAILED' as const }
      const marked = ids.length
        ? await tx.channelOrderLine.updateMany({
            where: { channelId, externalOrderId: { in: ids }, ...unresolvedWhere },
            data: { claimStatus: REFRESH_CANCEL_MARK, rawHash: '' },
          })
        : { count: 0 }
      await tx.channelFulfillmentSetting.update({
        where: { channelId },
        data: { observeLease: Prisma.DbNull },
      })
      return { accepted: true, status, cancelled: marked.count }
    },
    { timeout: 20_000 }
  )
}
