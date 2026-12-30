/**
 * 문의 보관 파기 — 원문 만료·스팸 30일·분석 기록 3년·고객 삭제 요청의 공용 코어.
 * 계획: docs/plans/2026-11-29-inquiry-deck.md "보관 파기 구현 메모".
 *
 * DB 를 먼저 파기하고 Slack 메시지 위치는 InquirySlackTombstone 에 남겨 재시도한다.
 * 로그·반환에는 사유 코드와 건수만 담는다(본문·연락처 금지).
 */
import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { decryptBotToken } from '@/lib/slack/token-crypto'
import { chatUpdate } from '@/lib/slack/client'
import { drainLedger, ledgerLiveAttachments } from '@/lib/inquiry/attachments/ledger'

const DAY = 24 * 60 * 60 * 1000
export const RETENTION_BATCH = 100
export const DEFAULT_RAW_RETENTION_MONTHS = 12
const SPAM_DAYS = 30
const ANALYSIS_YEARS = 3
const UNKNOWN_GRACE_MS = DAY
export const TOMBSTONE_BATCH = 100
export const PURGED_SLACK_TEXT = '보관 기간이 지나 문의 내용을 삭제했습니다'
/** Slack 에 이미 없는 메시지 — 지운 것과 같으니 tombstone 을 정리한다(channel_not_found·not_in_channel 은 채널·봇 상태 문제라 남겨 재시도·화면 표시) */
const SLACK_GONE_ERRORS = ['message_not_found']

/** expire: 원문 만료(행 유지) / spam·old·manual: 행 삭제 */
export type PurgeMode = 'expire' | 'spam' | 'old' | 'manual'

export type PurgeFailReason = 'not_found' | 'not_eligible' | 'sending' | 'changed'
export type PurgeResult =
  | { ok: true; coords: SlackCoord[] }
  | { ok: false; reason: PurgeFailReason }

export type SlackCoord = { channelId: string; ts: string }

/** 보관 개월 수 재검증 — 허용값(3·6·12) 밖이면 12 */
export function normalizeRetentionMonths(v: unknown): number {
  return typeof v === 'number' && [3, 6, 12].includes(v) ? v : DEFAULT_RAW_RETENTION_MONTHS
}

export function addMonths(d: Date, months: number): Date {
  const r = new Date(d)
  r.setMonth(r.getMonth() + months)
  return r
}

/** 원문 보관 만료일 — 마지막 처리일(없으면 접수일)에서 보관 개월 수를 더한다. 파기 판정과 상세 화면이 같이 쓴다 */
export function rawRetentionDeadline(
  row: { lastHandledAt: Date | null; createdAt: Date },
  months: number
): Date {
  return addMonths(row.lastHandledAt ?? row.createdAt, months)
}

type EligibilityRow = {
  status: string
  sendState: string
  sendAttemptAt: Date | null
  createdAt: Date
  lastHandledAt: Date | null
  rawPurgedAt: Date | null
}

/** 모드별 대상 판정 — 선정·파기 직전 재검증이 같은 함수를 쓴다 */
export function isPurgeEligible(
  row: EligibilityRow,
  mode: PurgeMode,
  now: Date,
  rawRetentionMonths: number
): { ok: true } | { ok: false; reason: 'sending' | 'not_eligible' } {
  if (row.sendState === 'SENDING') return { ok: false, reason: 'sending' }
  if (mode === 'manual') return { ok: true }
  if (mode === 'expire') {
    if (row.rawPurgedAt) return { ok: false, reason: 'not_eligible' }
    // 결과 미확인(UNKNOWN)은 1일이 지나면 늦은 완료 가능성이 없다
    if (
      row.sendState === 'UNKNOWN' &&
      (!row.sendAttemptAt || row.sendAttemptAt.getTime() > now.getTime() - UNKNOWN_GRACE_MS)
    )
      return { ok: false, reason: 'not_eligible' }
    return rawRetentionDeadline(row, rawRetentionMonths) < now
      ? { ok: true }
      : { ok: false, reason: 'not_eligible' }
  }
  if (mode === 'spam') {
    return row.status === 'SPAM_SUSPECTED' &&
      row.createdAt.getTime() < now.getTime() - SPAM_DAYS * DAY
      ? { ok: true }
      : { ok: false, reason: 'not_eligible' }
  }
  return row.createdAt < addMonths(now, -12 * ANALYSIS_YEARS)
    ? { ok: true }
    : { ok: false, reason: 'not_eligible' }
}

const rowSelect = {
  id: true,
  spaceId: true,
  status: true,
  sendState: true,
  sendAttemptAt: true,
  replyCycle: true,
  createdAt: true,
  lastHandledAt: true,
  rawPurgedAt: true,
  slackChannelId: true,
  slackMessageTs: true,
} satisfies Prisma.InquiryConversationSelect

type Db = Pick<
  Prisma.TransactionClient,
  'inquiryConversation' | 'agentPendingAction' | 'inquirySettings'
>

/** 이 대화의 모든 Slack 메시지 위치 — 대화 알림 + 답장 action(메시지 연결과 무관) */
async function collectCoords(
  db: Db,
  spaceId: string,
  conv: { id: string; slackChannelId: string | null; slackMessageTs: string | null }
) {
  const actions = await db.agentPendingAction.findMany({
    where: {
      spaceId,
      actionType: 'inquiry.reply.send',
      payload: { path: ['conversationId'], equals: conv.id },
    },
    select: { id: true, slackChannelId: true, slackMessageTs: true },
  })
  const coords = new Map<string, SlackCoord>()
  const add = (channelId: string | null, ts: string | null) => {
    if (channelId && ts) coords.set(`${channelId}:${ts}`, { channelId, ts })
  }
  add(conv.slackChannelId, conv.slackMessageTs)
  for (const a of actions) add(a.slackChannelId, a.slackMessageTs)
  return {
    actionIds: actions.map((a) => a.id).sort(),
    coords: [...coords.values()],
    key: [...coords.keys()].sort().join('|'),
  }
}

async function monthsOf(db: Db, spaceId: string) {
  const s = await db.inquirySettings.findUnique({
    where: { spaceId },
    select: { rawRetentionMonths: true },
  })
  return normalizeRetentionMonths(s?.rawRetentionMonths)
}

/**
 * 대화 한 건을 조건부로 파기한다.
 * ① 좌표 수집 → ② 한 트랜잭션에서 대화 행 잠금·재검증·tombstone 기록·DB 파기.
 * 그 사이 상태·좌표가 바뀌었으면 아무것도 바꾸지 않고 사유를 돌려준다(다음 실행에서 재시도).
 */
export async function purgeConversation(
  conversationId: string,
  mode: PurgeMode,
  opts: { spaceId?: string; now?: Date } = {}
): Promise<PurgeResult> {
  const now = opts.now ?? new Date()
  const pre = await prisma.inquiryConversation.findFirst({
    where: { id: conversationId, ...(opts.spaceId ? { spaceId: opts.spaceId } : {}) },
    select: rowSelect,
  })
  if (!pre) return { ok: false, reason: 'not_found' }
  const preElig = isPurgeEligible(pre, mode, now, await monthsOf(prisma, pre.spaceId))
  if (!preElig.ok) return preElig
  const collected = await collectCoords(prisma, pre.spaceId, pre)

  let ledgerIds: string[] = []
  const result = await prisma.$transaction(async (tx) => {
    // 같은 대화를 쓰는 경로(발송 게이트·완료 처리)와 직렬화. 오래 잠겨 있으면 3초 뒤 포기(연결을 붙잡지 않음) → 다음 날 재시도
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`
    await tx.$queryRaw`SELECT id FROM "InquiryConversation" WHERE id = ${conversationId} FOR UPDATE`
    const cur = await tx.inquiryConversation.findUnique({
      where: { id: conversationId },
      select: rowSelect,
    })
    if (!cur) return { ok: false as const, reason: 'not_found' as const }
    const elig = isPurgeEligible(cur, mode, now, await monthsOf(tx, cur.spaceId))
    if (!elig.ok) return elig
    // 재오픈·발송 주기 변경 — 판정 이후 상태가 바뀜
    if (
      cur.replyCycle !== pre.replyCycle ||
      cur.status !== pre.status ||
      cur.sendState !== pre.sendState
    )
      return { ok: false as const, reason: 'changed' as const }
    const fresh = await collectCoords(tx, cur.spaceId, cur)
    // 새 답장 action 이 생겼거나 좌표가 늘었으면 중단
    if (fresh.key !== collected.key || fresh.actionIds.join() !== collected.actionIds.join())
      return { ok: false as const, reason: 'changed' as const }

    for (const c of fresh.coords) {
      await tx.inquirySlackTombstone.upsert({
        where: { channelId_ts: { channelId: c.channelId, ts: c.ts } },
        create: { spaceId: cur.spaceId, channelId: c.channelId, ts: c.ts },
        update: {},
      })
    }
    // action payload 의 해시·메시지 id 도 지운다(대화 id 만 남김)
    if (fresh.actionIds.length > 0) {
      await tx.agentPendingAction.updateMany({
        where: { id: { in: fresh.actionIds } },
        data: {
          payload: { conversationId, purged: true },
          slackChannelId: null,
          slackMessageTs: null,
        },
      })
    }
    // 감사 기록의 인자 요약에도 해시·메시지 id 가 남으므로 같이 덮어쓴다
    if (fresh.actionIds.length > 0) {
      await tx.toolAuditLog.updateMany({
        where: { spaceId: cur.spaceId, actionId: { in: fresh.actionIds } },
        data: { argsSummary: JSON.stringify({ conversationId, purged: true }) },
      })
    }
    if (mode === 'expire') {
      // 행은 남기고 첨부만 파기 표시(deletedAt) + 원장
      ledgerIds = (await ledgerLiveAttachments(tx, { conversationId }, 'mark', now)).ledgerIds
      await tx.inquiryMessage.deleteMany({ where: { conversationId } })
      await tx.inquiryConversation.update({
        where: { id: conversationId },
        data: {
          contactNameEnc: null,
          contactNameIv: null,
          contactEmailEnc: null,
          contactEmailIv: null,
          contactPhoneEnc: null,
          contactPhoneIv: null,
          contactEmailHash: null,
          customerContextEnc: null,
          customerContextIv: null,
          customerKeyHash: null,
          summary: null,
          spamReason: null,
          resolvedNote: null,
          holdReason: null,
          heldAt: null,
          internalMemo: null,
          userAgent: null,
          slackChannelId: null,
          slackMessageTs: null,
          sendLockActionId: null,
          ipHash: 'purged',
          rawPurgedAt: now,
        },
      })
    } else {
      // 첨부 행은 Restrict FK 라 먼저 원장으로 옮기고 지운다
      ledgerIds = (await ledgerLiveAttachments(tx, { conversationId }, 'delete', now)).ledgerIds
      // 메시지는 FK cascade 로 함께 삭제된다
      await tx.inquiryConversation.delete({ where: { id: conversationId } })
    }
    return { ok: true as const, coords: fresh.coords }
  })
  // 커밋 뒤 파일 삭제(best-effort) — 실패하면 원장이 남아 cron 이 재시도
  if (result.ok && ledgerIds.length > 0)
    await drainLedger(ledgerIds, new Date()).catch(() => undefined)
  return result
}

/** 사유 코드만 남기는 로그용 */
const errCode = (e: unknown) => (e instanceof Error ? e.name : typeof e)

/**
 * 파기 뒤에 게시가 끝나 좌표가 저장된 답장 승인 알림을 지울 목록으로 옮긴다.
 * (파기는 그 시점의 좌표만 모으므로, 진행 중이던 notifyPendingAction 이 나중에 action 행에 좌표를 쓰면 놓친다.)
 */
async function adoptLatePostedActionCoords() {
  const late = await prisma.agentPendingAction.findMany({
    where: {
      actionType: 'inquiry.reply.send',
      payload: { path: ['purged'], equals: true },
      slackMessageTs: { not: null },
    },
    select: { id: true, spaceId: true, slackChannelId: true, slackMessageTs: true },
    take: TOMBSTONE_BATCH,
  })
  for (const a of late) {
    if (!a.slackChannelId || !a.slackMessageTs) continue
    await prisma.$transaction([
      prisma.inquirySlackTombstone.upsert({
        where: { channelId_ts: { channelId: a.slackChannelId, ts: a.slackMessageTs } },
        create: { spaceId: a.spaceId, channelId: a.slackChannelId, ts: a.slackMessageTs },
        update: {},
      }),
      prisma.agentPendingAction.update({
        where: { id: a.id },
        data: { slackChannelId: null, slackMessageTs: null },
      }),
    ])
  }
}

/**
 * tombstone 의 Slack 메시지를 "삭제했습니다" 한 줄로 바꾼다.
 * 성공·이미 없음이면 행 삭제, 그 밖(설치 해제·권한·네트워크)은 attempts+1 로 남겨 계속 재시도.
 */
export async function processTombstones(opts: { coords?: SlackCoord[]; limit?: number } = {}) {
  if (opts.coords && opts.coords.length === 0) return { cleared: 0, remaining: 0 }
  if (!opts.coords) await adoptLatePostedActionCoords()
  const rows = await prisma.inquirySlackTombstone.findMany({
    where: opts.coords
      ? { OR: opts.coords.map((c) => ({ channelId: c.channelId, ts: c.ts })) }
      : {},
    // 계속 실패하는 행이 앞자리를 막지 않게 시도 횟수 적은 것부터
    orderBy: [{ attempts: 'asc' }, { createdAt: 'asc' }],
    take: opts.limit ?? TOMBSTONE_BATCH,
  })
  const tokens = new Map<string, string | null>()
  const tokenOf = async (spaceId: string) => {
    if (tokens.has(spaceId)) return tokens.get(spaceId) ?? null
    const inst = await prisma.slackInstallation.findUnique({
      where: { spaceId },
      select: { botToken: true, botTokenIv: true },
    })
    let token: string | null = null
    try {
      token = inst ? decryptBotToken(inst.botToken, inst.botTokenIv) : null
    } catch {
      token = null
    }
    tokens.set(spaceId, token)
    return token
  }
  let cleared = 0
  let remaining = 0
  for (const row of rows) {
    let error: string | null = null
    const token = await tokenOf(row.spaceId)
    if (!token) error = 'no_installation'
    else {
      try {
        const res = await chatUpdate(token, {
          channel: row.channelId,
          ts: row.ts,
          text: PURGED_SLACK_TEXT,
          blocks: [{ type: 'section', text: { type: 'mrkdwn', text: PURGED_SLACK_TEXT } }],
        })
        if (!res.ok && !SLACK_GONE_ERRORS.includes(res.error ?? '')) error = res.error ?? 'unknown'
      } catch (e) {
        error = `network_${errCode(e)}`.slice(0, 60)
      }
    }
    if (!error) {
      await prisma.inquirySlackTombstone.deleteMany({ where: { id: row.id } })
      cleared++
    } else {
      remaining++
      await prisma.inquirySlackTombstone.update({
        where: { id: row.id },
        data: { attempts: { increment: 1 }, lastError: error.slice(0, 60) },
      })
    }
  }
  return { cleared, remaining }
}

/** 고객 삭제 요청 — 즉시 삭제하고 tombstone 즉시 처리까지 시도. remaining 은 Slack 에 남은 메시지 수 */
export async function deleteConversationNow(spaceId: string, conversationId: string) {
  const r = await purgeConversation(conversationId, 'manual', { spaceId })
  if (!r.ok) return r
  const t = await processTombstones({ coords: r.coords })
  return { ok: true as const, slackRemaining: t.remaining }
}

/** 모드별 대상 id 선정(오래된 순) */
async function selectTargets(mode: PurgeMode, now: Date, take: number): Promise<string[]> {
  const notSending = {
    OR: [
      { sendState: { in: ['IDLE', 'SENT'] as ('IDLE' | 'SENT')[] } },
      {
        sendState: 'UNKNOWN' as const,
        sendAttemptAt: { lt: new Date(now.getTime() - UNKNOWN_GRACE_MS) },
      },
    ],
  }
  const pick = async (where: Prisma.InquiryConversationWhereInput, n: number) =>
    (
      await prisma.inquiryConversation.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        take: n,
        select: { id: true },
      })
    ).map((r) => r.id)

  if (mode === 'spam') {
    return pick(
      {
        status: 'SPAM_SUSPECTED',
        createdAt: { lt: new Date(now.getTime() - SPAM_DAYS * DAY) },
        sendState: { not: 'SENDING' },
      },
      take
    )
  }
  if (mode === 'old') {
    return pick(
      {
        createdAt: { lt: addMonths(now, -12 * ANALYSIS_YEARS) },
        sendState: { not: 'SENDING' },
      },
      take
    )
  }
  // expire — Space 별 보관 개월 수로 묶어 조회(설정 행이 없는 Space 는 기본 12개월)
  const settings = await prisma.inquirySettings.findMany({
    select: { spaceId: true, rawRetentionMonths: true },
  })
  const byMonths = new Map<number, string[]>()
  for (const s of settings) {
    const m = normalizeRetentionMonths(s.rawRetentionMonths)
    byMonths.set(m, [...(byMonths.get(m) ?? []), s.spaceId])
  }
  const groups: { months: number; spaceId: Prisma.InquiryConversationWhereInput['spaceId'] }[] = [
    ...[...byMonths].map(([months, ids]) => ({ months, spaceId: { in: ids } })),
    {
      months: DEFAULT_RAW_RETENTION_MONTHS,
      spaceId: settings.length > 0 ? { notIn: settings.map((s) => s.spaceId) } : undefined,
    },
  ]
  const ids: string[] = []
  for (const g of groups) {
    if (ids.length >= take) break
    const cutoff = addMonths(now, -g.months)
    ids.push(
      ...(await pick(
        {
          rawPurgedAt: null,
          spaceId: g.spaceId,
          AND: [
            {
              OR: [
                { lastHandledAt: { lt: cutoff } },
                { lastHandledAt: null, createdAt: { lt: cutoff } },
              ],
            },
            notSending,
          ],
        },
        take - ids.length
      ))
    )
  }
  return ids
}

/** 일일 cron 본체 — 건수만 돌려준다 */
export async function runInquiryRetentionSweep(now = new Date()) {
  const out = {
    expired: 0,
    spamDeleted: 0,
    oldDeleted: 0,
    deliveriesDeleted: 0,
    webhookEventsDeleted: 0,
    skipped: 0,
    tombstonesCleared: 0,
    tombstonesRemaining: 0,
  }
  const run = async (mode: PurgeMode, key: 'expired' | 'spamDeleted' | 'oldDeleted') => {
    for (const id of await selectTargets(mode, now, RETENTION_BATCH)) {
      try {
        const r = await purgeConversation(id, mode, { now })
        if (r.ok) out[key]++
        else out.skipped++
      } catch (e) {
        out.skipped++
        console.error('[inquiry-retention] 파기 실패', { mode, reason: errCode(e) })
      }
    }
  }
  await run('expire', 'expired')
  await run('spam', 'spamDeleted')
  await run('old', 'oldDeleted')
  // 워크덱 기본 발송 원장은 메시지 수명과 분리 — 90일, 웹훅 이벤트는 30일 뒤 지운다
  const deliveries = await prisma.inquiryReplyDelivery.deleteMany({
    where: { createdAt: { lt: new Date(now.getTime() - 90 * DAY) } },
  })
  const events = await prisma.resendWebhookEvent.deleteMany({
    where: { createdAt: { lt: new Date(now.getTime() - 30 * DAY) } },
  })
  out.deliveriesDeleted = deliveries.count
  out.webhookEventsDeleted = events.count
  const t = await processTombstones()
  out.tombstonesCleared = t.cleared
  out.tombstonesRemaining = t.remaining
  return out
}
