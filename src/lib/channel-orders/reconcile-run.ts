/** 대사 실행 — DB 로드 → 게이트 → (diagnose 리포트 | 판정) → PipelineOperation(RECONCILE) + Slack 「오늘 할 일」. */
import { buildAppUrl } from '@/lib/domain'
import { SELLER_HUB_SHIPPING_CHANNEL_ORDERS_PATH } from '@/lib/deck-routes'
import { prisma } from '@/lib/prisma'
import { escapeMrkdwn } from '@/lib/slack/mrkdwn'
import { sendSpaceNotification } from '@/lib/slack/send-notification'
import { loadItemResolver } from '@/lib/del/resolve-order-items'
import { normalizeAlias } from '@/lib/sh/product-matching'
import { planFulfillment, type Part, type PreviewSummary } from './fulfill-candidates'
import {
  ARRIVAL_GUARANTEE,
  counts as verdictCounts,
  diagnose,
  evaluateGate,
  judge,
  judgeWindowFor,
  keyOf,
  type DiagnoseReport,
  type ExcelOrder,
  type Finding,
  type JudgeWindow,
  type ObsLine,
  type ScanLine,
  type Verdict,
} from './reconcile'
import { isCancelled, normalizeOrderNumber } from './normalize'
import { cleanupStaleOperations, purgeOldScanLines } from './operations'
import {
  kstMidnight,
  parseMatchRule,
  type Adapter,
  type MatchRule,
  type ObserveCursor,
} from './types'

const DAY = 86_400_000

/** adminUrl = 채널 관리자 화면(리포트에서 채널명 링크). 주문 상세 딥링크 형식은 근거가 없어 쓰지 않는다. */
type Ch = { channel: string; channelId: string; adminUrl?: string | null }
export type ChannelOutcome =
  | (Ch & { mode: 'diagnose'; report: DiagnoseReport })
  | (Ch & { mode: 'judge'; verdict: Verdict; old: Finding[] })
  | (Ch & { mode: 'unjudgeable'; reasons: string[] })

export type SettingRow = Awaited<ReturnType<typeof loadSettings>>[number]

export const loadSettings = (spaceId: string) =>
  prisma.channelFulfillmentSetting.findMany({
    where: { spaceId, observeEnabled: true },
    include: { channel: { select: { id: true, name: true, adminUrl: true } } },
  })

/**
 * 대조용 DelOrder 조회 조건. 교환은 주문번호가 비어도 읽어야 하므로 주문번호 OR 을 쓰되,
 * 기존 「이 채널 또는 채널 미지정」 OR 과는 AND 로 묶는다(다른 채널 주문이 섞이면 안 된다).
 */
export function delOrderWhere(spaceId: string, channelId: string, now: Date) {
  return {
    spaceId,
    // 관측 로드 범위(30일)와 동일 + 여유 1일 — W 밖 등록도 B 짝 찾기에 쓴다. A/D 필터는 judge() 가 한다.
    orderDate: { gte: new Date(now.getTime() - 31 * DAY) },
    batch: { source: 'MANUAL' as const },
    AND: [
      { OR: [{ channelId }, { channelId: null }] },
      { OR: [{ orderNumber: { not: null } }, { orderType: 'EXCHANGE' as const }] },
    ],
  }
}

type DelOrderRow = {
  orderNumber: string | null
  orderDate: Date
  createdAt?: Date
  channelId: string | null
  shippingMethodId?: string | null
  orderType: 'NORMAL' | 'EXCHANGE'
  originalOrderNumber: string | null
  batch: { status: string }
  items: Array<{ quantity: number; optionId: string | null; listingId: string | null }>
}

/**
 * 엑셀(수동 등록) 주문을 판정 입력으로 나눈다.
 * - excel: NORMAL 이고 주문번호가 있는 행만 → A·C·D·B 어디에도 교환이 영향을 주지 않는다.
 * - exchanges: 이 채널의 EXCHANGE 행. 원 주문번호(정규화)별 수량 — 원 주문과 짝짓기용.
 */
export function splitDelOrders(rows: DelOrderRow[], channelId: string) {
  const excel: ExcelOrder[] = []
  const exchanges: Array<{ ref: string; qty: number }> = []
  for (const o of rows) {
    const quantity = o.items.reduce((n, i) => n + i.quantity, 0)
    if (o.orderType === 'EXCHANGE') {
      const ref = o.originalOrderNumber ? normalizeOrderNumber(o.originalOrderNumber) : ''
      if (o.channelId === channelId && ref) exchanges.push({ ref, qty: quantity })
      continue
    }
    if (o.orderNumber == null) continue
    excel.push({
      orderNumber: o.orderNumber,
      orderDate: o.orderDate,
      createdAt: o.createdAt,
      quantity,
      completed: o.batch.status === 'COMPLETED',
      targets: o.items.map((i) =>
        i.listingId ? `L:${i.listingId}` : i.optionId ? `O:${i.optionId}` : null
      ),
      channelLinked: o.channelId === channelId,
      shippingMethodId: o.shippingMethodId ?? null,
    })
  }
  return { excel, exchanges }
}

async function loadChannelInputs(s: SettingRow, now: Date) {
  const channelId = s.channelId
  // 대사 한 번의 판정 창 W 는 가장 최근 전수 조회의 시작 시각으로 정해진다(없으면 지금 기준 — 어차피 게이트에서 판정 불가).
  const lastScan = await prisma.pipelineOperation.findFirst({
    where: { channelId, kind: 'FULL_SCAN' },
    orderBy: { startedAt: 'desc' },
  })
  const window: JudgeWindow = judgeWindowFor(lastScan?.startedAt ?? now)
  const [lines, aliases, delOrders, recentObserve] = await Promise.all([
    prisma.channelOrderLine.findMany({
      where: {
        channelId,
        // 30일 전체 — B·E 판정 범위(paidAt∈W 또는 미종결)는 judge() 가 거르고, 엑셀 짝 찾기는 전체에서 한다.
        paidAt: { gte: new Date(now.getTime() - 30 * DAY) },
      },
    }),
    prisma.channelProductAlias.findMany({
      where: { channelId },
      select: { aliasName: true, optionId: true, listingId: true },
    }),
    prisma.delOrder.findMany({
      where: delOrderWhere(s.spaceId, channelId, now),
      select: {
        orderNumber: true,
        orderDate: true,
        createdAt: true,
        channelId: true,
        shippingMethodId: true,
        orderType: true,
        originalOrderNumber: true,
        batch: { select: { status: true } },
        items: { select: { quantity: true, optionId: true, listingId: true } },
      },
    }),
    prisma.pipelineOperation.findMany({
      where: { channelId, kind: 'OBSERVE', startedAt: { gte: new Date(now.getTime() - DAY) } },
      select: { status: true, startedAt: true },
    }),
  ])
  const aliasMap = new Map(
    aliases.map((a) => [a.aliasName, a.listingId ? `L:${a.listingId}` : `O:${a.optionId}`])
  )
  const obs: ObsLine[] = lines.map((l) => ({
    key: l.externalLineKey,
    orderId: l.externalOrderId,
    quantity: l.quantity,
    status: l.channelStatus,
    claimStatus: l.claimStatus,
    paidAt: l.paidAt,
    shippingDueAt: l.shippingDueAt,
    trackingNumber: l.trackingNumber,
    dispatchedAt: l.dispatchedAt,
    deliveryKind: l.deliveryKind,
    productName: l.productName,
    optionText: l.optionText,
    target:
      aliasMap.get(normalizeAlias(`${l.productName} ${l.optionText ?? ''}`)) ??
      aliasMap.get(normalizeAlias(l.productName)) ??
      null,
    lastSeenAt: l.lastSeenAt,
  }))
  const { excel, exchanges } = splitDelOrders(delOrders, channelId)
  const scanLines: ScanLine[] =
    lastScan?.status === 'SUCCEEDED'
      ? (
          await prisma.channelOrderScanLine.findMany({
            where: { operationId: lastScan.id, paidAt: { gte: window.from, lt: window.to } },
          })
        ).map((r) => ({
          key: r.externalLineKey,
          orderId: r.externalOrderId,
          quantity: r.quantity,
          status: r.channelStatus,
          paidAt: r.paidAt,
        }))
      : []
  return { obs, excel, exchanges, scanLines, lastScan, recentObserve, window }
}

/**
 * 자동 등록 미리보기 입력 — 판정 범위(최근 7일·1영업일 경과)에 여유를 둔 8~9일만 읽고 planFulfillment 가 거른다.
 * splitDelOrders 는 수량을 합쳐 버리고 delOrderWhere 는 주문번호 없는 등록을 빼므로 따로 읽는다.
 * 상품 해석은 배송 등록과 같은 loadItemResolver, 비교 단위는 출고 옵션×수량. PII 는 읽지 않는다.
 */
export async function loadFulfillPreview(s: SettingRow, now: Date): Promise<PreviewSummary> {
  const today = kstMidnight(now)
  const [lines, orders] = await Promise.all([
    prisma.channelOrderLine.findMany({
      where: {
        spaceId: s.spaceId,
        channelId: s.channelId,
        paidAt: { gte: new Date(today - 8 * DAY) },
      },
      select: {
        externalLineKey: true,
        externalOrderId: true,
        productName: true,
        optionText: true,
        quantity: true,
        channelStatus: true,
        claimStatus: true,
        paidAt: true,
        trackingNumber: true,
        dispatchedAt: true,
        deliveryKind: true,
      },
    }),
    prisma.delOrder.findMany({
      where: {
        spaceId: s.spaceId,
        orderDate: { gte: new Date(today - 31 * DAY) },
        orderType: 'NORMAL',
        batch: { source: 'MANUAL' },
        OR: [{ channelId: s.channelId }, { channelId: null }],
      },
      select: {
        id: true,
        orderNumber: true,
        orderDate: true,
        channelId: true,
        items: {
          select: {
            quantity: true,
            optionId: true,
            fulfillments: { select: { optionId: true, quantity: true } },
            listing: {
              select: {
                items: {
                  select: {
                    optionId: true,
                    quantity: true,
                    option: { select: { deletedAt: true } },
                  },
                },
              },
            },
          },
        },
      },
    }),
  ])
  const names = (l: (typeof lines)[number]) => [
    `${l.productName} ${l.optionText ?? ''}`,
    l.productName,
  ]
  const resolve = await loadItemResolver(s.spaceId, [s.channelId], lines.flatMap(names))
  const partsOf = (l: (typeof lines)[number]): Part[] | null => {
    // 옵션이 붙은 이름 우선, 없으면 상품명 — 대사(loadChannelInputs)와 같은 순서.
    for (const name of names(l)) {
      const r = resolve(name, l.quantity)
      if (r.fulfillments.length) return r.fulfillments
      if (r.optionId) return [{ optionId: r.optionId, quantity: l.quantity }]
    }
    return null
  }
  const itemParts = (i: (typeof orders)[number]['items'][number]): Part[] | null => {
    if (i.fulfillments.length) return i.fulfillments
    if (i.optionId) return [{ optionId: i.optionId, quantity: i.quantity }]
    // 삭제 옵션이 섞이면 비교 불가 — loadItemResolver 의 미매칭 처리와 같다.
    if (!i.listing?.items.length || i.listing.items.some((x) => x.option.deletedAt)) return null
    return i.listing.items.map((x) => ({
      optionId: x.optionId,
      quantity: x.quantity * i.quantity,
    }))
  }
  return planFulfillment({
    adapter: s.adapter as Adapter,
    rule: parseMatchRule(s.matchKeyRule),
    now,
    lines: lines.map((l) => ({
      key: l.externalLineKey,
      orderId: l.externalOrderId,
      status: l.channelStatus,
      claimStatus: l.claimStatus,
      paidAt: l.paidAt,
      trackingNumber: l.trackingNumber,
      dispatchedAt: l.dispatchedAt,
      deliveryKind: l.deliveryKind,
      parts: partsOf(l),
    })),
    manual: orders.map((o) => {
      const parts = o.items.map(itemParts)
      return {
        id: o.id,
        orderNumber: o.orderNumber,
        channelLinked: o.channelId === s.channelId,
        orderDate: o.orderDate,
        parts: parts.every((p) => p) ? parts.flatMap((p) => p!) : null,
      }
    }),
  }).summary
}

/** 채널에 저장한 관리자 URL 우선. 없으면 공식 관리자 첫 화면 — 카페24는 관리자 경로 근거가 없어 링크 없음. */
const ADMIN_HOME: Record<string, string> = {
  coupang: 'https://wing.coupang.com',
  naver: 'https://sell.smartstore.naver.com',
}
const SAFE_URL = /^https:\/\/[^\s|<>]+$/
export const adminUrlFor = (adapter: string, adminUrl: string | null | undefined) =>
  adminUrl && SAFE_URL.test(adminUrl) ? adminUrl : (ADMIN_HOME[adapter] ?? null)

const lastSucceeded = (ops: Array<{ status: string; startedAt: Date }>) =>
  ops
    .filter((o) => o.status === 'SUCCEEDED')
    .reduce<Date | null>((m, o) => (!m || o.startedAt > m ? o.startedAt : m), null)

export async function reconcileChannel(s: SettingRow, now: Date): Promise<ChannelOutcome> {
  const ch = {
    channel: `${s.channel.name}(${s.adapter})`,
    channelId: s.channelId,
    adminUrl: adminUrlFor(s.adapter, s.channel.adminUrl),
  }
  const inp = await loadChannelInputs(s, now)
  if (s.reconcileMode !== 'judge') {
    return { ...ch, mode: 'diagnose', report: diagnose({ obs: inp.obs, excel: inp.excel }) }
  }
  const reasons = evaluateGate({
    now,
    recentObserve: inp.recentObserve,
    cursor: (s.observeCursor as ObserveCursor | null) ?? null,
    lastScan: inp.lastScan && {
      status: inp.lastScan.status,
      finishedAt: inp.lastScan.finishedAt,
      counts: inp.lastScan.counts as never,
    },
  })
  if (reasons.length) return { ...ch, mode: 'unjudgeable', reasons }
  const rule = parseMatchRule(s.matchKeyRule)
  return {
    ...ch,
    mode: 'judge',
    old: await loadOldUnprocessed(s.channelId, rule, now),
    verdict: judge({
      now,
      window: inp.window,
      obs: inp.obs,
      scan: inp.scanLines,
      excel: inp.excel,
      rule,
      lastObservedAt: lastSucceeded(inp.recentObserve),
      exchanges: inp.exchanges,
    }),
  }
}

/** 결제 30~90일 전인데 아직 출고·송장이 없는 관측 행 — 판정 입력(30일)과 분리해 「오래된 미처리」로만 보인다. */
async function loadOldUnprocessed(channelId: string, rule: MatchRule, now: Date) {
  const rows = await prisma.channelOrderLine.findMany({
    where: {
      channelId,
      // ponytail: 90일 상한 — 더 오래된 미처리는 리포트에서 빠진다. 필요해지면 상한을 늘린다.
      paidAt: { gte: new Date(now.getTime() - 90 * DAY), lt: new Date(now.getTime() - 30 * DAY) },
      dispatchedAt: null,
      trackingNumber: null,
      deliveryKind: { not: ARRIVAL_GUARANTEE },
    },
    select: {
      externalLineKey: true,
      externalOrderId: true,
      productName: true,
      paidAt: true,
      channelStatus: true,
      claimStatus: true,
    },
  })
  return rows
    .filter((r) => !isCancelled(r))
    .map(
      (r): Finding => ({
        ref: r.externalOrderId,
        note: '결제 30일 넘은 미처리',
        key: rule
          ? keyOf({ key: r.externalLineKey, orderId: r.externalOrderId }, rule.field)
          : normalizeOrderNumber(r.externalOrderId),
        productName: r.productName,
        paidAt: r.paidAt,
      })
    )
}

// ─── Slack 「오늘 할 일」 리포트 ─────────────────────────────────────────────

const pct = (m: number, t: number) => (t ? `${Math.round((m / t) * 100)}%` : '-')

export const REASON_KO: Record<string, string> = {
  observe_failed_recent: '최근 수집 실패',
  cursor_lag: '수집 지연',
  catching_up: '밀린 수집 처리 중',
  scan_missing: '전수 조회 없음',
  scan_incomplete: '전수 조회 불완전',
  scan_period_short: '전수 조회 기간 부족',
}

/** 순서 = 중복 제거 우선순위. 한 주문은 앞 묶음에 한 번만. */
export const GROUPS = [
  { id: 'B', title: '배송 등록 안 된 주문' },
  { id: 'X', title: '교환 재발송 필요' },
  { id: 'R', title: '반품 — 3PL 환불 등록 확인' },
  { id: 'E', title: '출고 기한이 지났는데 송장이 없는 주문' },
  { id: 'A', title: '등록 수량·주문이 채널과 다른 주문' },
  { id: 'D', title: '채널에서 취소됐는데 배송 묶음에 남은 주문' },
  { id: 'OLD', title: '오래된 미처리 — 채널에서 직접 확인' },
] as const
export type GroupId = (typeof GROUPS)[number]['id']
/** 처리 완료(ack) 대상 묶음 — A·D 는 배송 데이터 자체가 어긋난 것이라 처리 완료로 숨기지 않는다. */
export const ACKABLE_GROUPS: readonly GroupId[] = ['B', 'X', 'R', 'E', 'OLD']
/** X·R 처리 완료는 묶음 접두 키로 저장한다 — B/E/OLD 처리 완료와 같은 주문이어도 서로 덮지 않는다. */
export const PREFIXED_ACK_GROUPS: readonly GroupId[] = ['X', 'R']
export const ackKeyOf = (group: GroupId, key: string) =>
  PREFIXED_ACK_GROUPS.includes(group) ? `${group}#${key}` : key
/** 처리 완료 행 → collectTodos skipKeys(`channelId|orderKey`, X·R 은 orderKey 가 이미 접두 키). */
export const ackSkipKeys = (acks: Array<{ channelId: string; orderKey: string }>) =>
  new Set(acks.map((a) => `${a.channelId}|${a.orderKey}`))
/** Slack 묶음 머리 링크 = 채널 주문 대조 화면의 해당 묶음. */
export const TODO_PAGE_PATH = SELLER_HUB_SHIPPING_CHANNEL_ORDERS_PATH
export const CONTEXT_LINE =
  '주문 대조 알림 — 판매채널 주문과 워크덱 배송 등록을 비교해 사람이 확인할 주문만 모았습니다.'
/** 메시지에 링크 걸린 채널명이 하나라도 있을 때만 맥락 줄 뒤에 붙인다. */
export const ADMIN_LINK_HINT = ' 채널명을 누르면 채널 관리자 화면이 열립니다.'
const MAX_ITEMS = 20
const MAX_SECTION = 2800 // Slack section text 3000자 제한

export type Item = {
  fullKey: string
  channelId: string
  channel: string
  adminUrl?: string | null
  f: Finding
  overdue?: Date
}

const cut = (s: string, n: number) => escapeMrkdwn(s.length > n ? `${s.slice(0, n)}…` : s)
/** 1일 미만은 시간, 그 이상은 일. */
export function ago(d: Date, now: Date): string {
  const ms = Math.max(0, now.getTime() - d.getTime())
  return ms < DAY ? `${Math.floor(ms / 3_600_000)}시간` : `${Math.floor(ms / DAY)}일`
}

function itemLine(group: string, it: Item, now: Date): string {
  const { f } = it
  const name = cut(it.channel, 20)
  const parts = [it.adminUrl ? `<${it.adminUrl}|${name}>` : name, cut(f.ref, 30)]
  if (f.productName) parts.push(cut(f.productName, 30))
  if (group === 'X') parts.push('교환 재발송 등록 필요 · 위킵 출고면 원 주문 환불은 위킵에')
  else if (group === 'R')
    parts.push(
      f.code === 'exchange_3pl'
        ? 'N배송 교환 — 위킵 처리 확인'
        : f.code === 'return_3pl'
          ? 'N배송 반품 — 위킵에 반품 요청 필요'
          : '반품 — 3PL 환불 등록 확인'
    )
  else if (group === 'E') parts.push(f.dueAt ? `기한 ${ago(f.dueAt, now)} 지남` : '출고 기한 지남')
  else if (f.code === 'excel_missing_in_obs') parts.push('등록했는데 채널 주문에 없음')
  else {
    if (f.code === 'qty_lt_excel') parts.push(`등록 ${f.registered}개 · 채널 ${f.channelQty}개`)
    if (f.paidAt) parts.push(`${ago(f.paidAt, now)} 전 결제`)
  }
  const warn = it.overdue ? ` · ⚠ 출고 기한 ${ago(it.overdue, now)} 지남` : ''
  return `• ${parts.join(' · ')}${warn}`
}

/** 줄들을 section 텍스트 길이 제한 안으로 나눈다. */
function pack(lines: string[]): string[] {
  const out: string[] = []
  let cur = ''
  for (const l of lines) {
    if (cur && cur.length + 1 + l.length > MAX_SECTION) {
      out.push(cur)
      cur = l
    } else cur = cur ? `${cur}\n${l}` : l
  }
  if (cur) out.push(cur)
  return out
}

export type TodoGroup = { id: GroupId; title: string; items: Item[] }
export type SuppressedItem = { group: GroupId; item: Item }

const fullKeyOf = (o: Ch, f: Finding) => `${o.channelId}|${f.key ?? normalizeOrderNumber(f.ref)}`

/**
 * 대사 결과 → 묶음별 할 일(Slack 리포트·채널 주문 대조 화면 공용). C·F·수집 내부 A(scan_vs_obs)는 제외.
 * - skipKeys(처리 완료): B·E·OLD 에서만 `seen.add` 전에 건너뛴다 → 같은 키의 A·D 는 그대로 보인다. 건너뛴 항목은 suppressed.
 * - reportedKeys: 이미 Slack 으로 보낸 항목(오후 회차) — 중복 제거(seen)에는 포함, 출력에서만 뺀다.
 */
export function collectTodos(
  outcomes: ChannelOutcome[],
  opts: { skipKeys?: Set<string>; reportedKeys?: Set<string> }
): { groups: TodoGroup[]; suppressed: SuppressedItem[] } {
  const judged = outcomes.filter((o) => o.mode === 'judge')
  const seen = new Set<string>()
  const suppressedSeen = new Set<string>()
  const suppressed: SuppressedItem[] = []
  const groups: TodoGroup[] = GROUPS.map((g) => ({ id: g.id, title: g.title, items: [] }))
  const pick = (o: (typeof judged)[number], id: GroupId): Finding[] =>
    id === 'OLD'
      ? o.old
      : id === 'A'
        ? o.verdict.A.filter((f) => f.code !== 'scan_vs_obs')
        : o.verdict[id]
  for (const g of groups) {
    for (const o of judged) {
      // 같은 주문의 가장 이른 출고 기한(B 항목 ⚠ 표시용)
      const due = new Map<string, Date>()
      if (g.id === 'B')
        for (const f of o.verdict.E) {
          const k = fullKeyOf(o, f)
          if (f.dueAt && (!due.has(k) || f.dueAt < due.get(k)!)) due.set(k, f.dueAt)
        }
      for (const f of pick(o, g.id)) {
        const k = fullKeyOf(o, f)
        const item: Item = {
          fullKey: k,
          channelId: o.channelId,
          channel: o.channel,
          adminUrl: o.adminUrl,
          f,
          overdue: due.get(k),
        }
        // ponytail: 처리 완료 뒤 출고 기한 지남(E)도 숨김, 되돌리기로 복구
        const ackKey = `${o.channelId}|${ackKeyOf(g.id, f.key ?? normalizeOrderNumber(f.ref))}`
        if (ACKABLE_GROUPS.includes(g.id) && opts.skipKeys?.has(ackKey)) {
          if (!suppressedSeen.has(ackKey)) {
            suppressedSeen.add(ackKey)
            suppressed.push({ group: g.id, item })
          }
          continue
        }
        if (seen.has(k)) continue
        seen.add(k)
        if (opts.reportedKeys?.has(k)) continue
        g.items.push(item)
      }
    }
  }
  // 같은 주문이 A·D 로 보이면 「처리 완료」 구역에는 두지 않는다(한 주문이 두 곳에 나오지 않게).
  return { groups, suppressed: suppressed.filter((x) => !seen.has(x.item.fullKey)) }
}

/** 처리 완료 행 — 처리 완료는 결제 뒤에만 생기고 후보는 결제 90일 이내뿐이라 100일 창이면 충분하다(개수 제한 없음). */
export const loadAcks = (spaceId: string, now: Date) =>
  prisma.channelOrderAck.findMany({
    where: { spaceId, createdAt: { gte: new Date(now.getTime() - 100 * DAY) } },
    orderBy: { createdAt: 'desc' },
  })

/** Slack 리포트·화면이 같이 쓰는 처리 완료 키(`channelId|orderKey`). */
export async function loadAckedKeys(spaceId: string, now: Date): Promise<Set<string>> {
  const rows = await loadAcks(spaceId, now)
  return new Set(rows.map((r) => `${r.channelId}|${r.orderKey}`))
}

export type TodoReport = { text: string; blocks: unknown[]; shownKeys: string[] }

/**
 * 대사 결과 → 사람이 처리할 일 묶음. C·F·수집 내부 A(scan_vs_obs)는 제외.
 * am: 할 일 전체(0건이면 「이상 없음」). pm: reportedKeys 에 없는 할 일만, 없으면 null(발송 안 함).
 */
export function buildTodoReport(input: {
  outcomes: ChannelOutcome[]
  now: Date
  slot: 'am' | 'pm'
  spaceId: string
  reportedKeys?: Set<string>
  ackedKeys?: Set<string>
}): TodoReport | null {
  const { outcomes, now, slot, spaceId } = input
  const reported = slot === 'pm' ? (input.reportedKeys ?? new Set<string>()) : new Set<string>()
  const judged = outcomes.filter((o) => o.mode === 'judge')
  const { groups } = collectTodos(outcomes, { skipKeys: input.ackedKeys, reportedKeys: reported })

  const total = groups.reduce((n, g) => n + g.items.length, 0)
  const unjudgeable = outcomes.filter((o) => o.mode === 'unjudgeable')
  const diagnoses = slot === 'am' ? outcomes.filter((o) => o.mode === 'diagnose') : []
  if (slot === 'pm' && total === 0) return null

  const lines: string[] = []
  const shownKeys: string[] = []
  let linked = false
  if (total > 0) {
    lines.push(slot === 'am' ? '*주문 처리 — 오늘 할 일*' : '*주문 처리 — 오늘 아직 안 알린 할 일*')
    for (const g of groups) {
      if (!g.items.length) continue
      const link = ` · <${buildAppUrl(`${TODO_PAGE_PATH}?spaceId=${encodeURIComponent(spaceId)}&group=${g.id}`)}|주문 대조 화면 열기>`
      lines.push('', `*${g.title}* ${g.items.length}건${link}`)
      for (const it of g.items.slice(0, MAX_ITEMS)) {
        lines.push(itemLine(g.id, it, now))
        shownKeys.push(it.fullKey)
        if (it.adminUrl) linked = true
      }
      if (g.items.length > MAX_ITEMS) lines.push(`외 ${g.items.length - MAX_ITEMS}건`)
    }
  } else if (judged.length) {
    lines.push(unjudgeable.length ? '확인한 채널은 주문 처리 이상 없음' : '주문 처리 이상 없음')
  }
  if (unjudgeable.length)
    lines.push(
      '',
      `수집 문제로 확인 못 한 채널: ${unjudgeable
        .map(
          (o) =>
            `${cut(o.channel, 20)}(${[...new Set(o.reasons.map((r) => REASON_KO[r] ?? r))].join(', ')})`
        )
        .join(', ')}`
    )
  for (const o of diagnoses) {
    const r = o.report
    lines.push(
      '',
      `*${cut(o.channel, 20)}* — 키 진단 모드(판정 안 함)`,
      `관측 ${r.observed}행 / 엑셀 ${r.excelTotal}건(이 채널 연결 ${r.excelLinked}, 미연결 ${r.excelUnlinked})`,
      `관측 주문번호 형식: ${r.obsPatterns.map((p) => `${cut(p.pattern, 30)}×${p.count}`).join(', ') || '-'}`,
      `엑셀 주문번호 형식: ${r.excelPatterns.map((p) => `${cut(p.pattern, 30)}×${p.count}`).join(', ') || '-'}`,
      `후보 키 일치율: ${r.matchRates.map((m) => `${m.field} ${pct(m.matched, m.total)}(${m.matched}/${m.total})`).join(', ')}`
    )
  }
  while (lines[0] === '') lines.shift()
  if (!lines.length) return null

  const summary = groups
    .filter((g) => g.items.length)
    .map((g) => `${g.title} ${g.items.length}건`)
    .join(' · ')
  return {
    text: total ? `주문 처리 할 일 — ${summary}` : lines[0],
    blocks: pack([CONTEXT_LINE + (linked ? ADMIN_LINK_HINT : ''), '', ...lines]).map((t) => ({
      type: 'section',
      text: { type: 'mrkdwn', text: t },
    })),
    shownKeys,
  }
}

const KST_H = 9 * 3_600_000
/** 오전(KST 12시 전) 회차 = 전체, 그 뒤 = 신규만. 정확한 09·18시 비교는 안 한다(cron 지연·수동 실행). */
export const slotOf = (now: Date): 'am' | 'pm' =>
  new Date(now.getTime() + KST_H).getUTCHours() < 12 ? 'am' : 'pm'

/** 같은 KST 날짜의 다른 RECONCILE 회차가 실제로 Slack 에 보낸 항목 키 합집합. */
async function reportedKeysToday(spaceId: string, now: Date, excludeId: string) {
  const ops = await prisma.pipelineOperation.findMany({
    where: {
      spaceId,
      kind: 'RECONCILE',
      id: { not: excludeId },
      startedAt: { gte: new Date(kstMidnight(now)), lte: now },
    },
    select: { counts: true },
  })
  const keys = new Set<string>()
  for (const op of ops) {
    const r = (op.counts as { reportedKeys?: unknown } | null)?.reportedKeys
    if (Array.isArray(r)) for (const k of r) if (typeof k === 'string') keys.add(k)
  }
  return keys
}

/** 모든 Space 의 관측 채널을 대사한다. */
export async function runReconcile(now = new Date()) {
  await cleanupStaleOperations(now)
  await purgeOldScanLines(now)
  const spaces = await prisma.channelFulfillmentSetting.findMany({
    where: { observeEnabled: true },
    distinct: ['spaceId'],
    select: { spaceId: true },
  })
  const slot = slotOf(now)
  const summary: Array<{ spaceId: string; channels: number; status: string; sent: boolean }> = []
  for (const { spaceId } of spaces) {
    const op = await prisma.pipelineOperation.create({
      data: { spaceId, kind: 'RECONCILE', startedAt: now },
    })
    try {
      const outcomes: ChannelOutcome[] = []
      for (const s of await loadSettings(spaceId)) outcomes.push(await reconcileChannel(s, now))
      const status = outcomes.some((o) => o.mode === 'unjudgeable') ? 'PARTIAL' : 'SUCCEEDED'
      const counts: Record<string, unknown> = Object.fromEntries(
        outcomes.map((o) => [
          o.channel,
          o.mode === 'judge'
            ? { ...verdictCounts(o.verdict), old: o.old.length }
            : o.mode === 'unjudgeable'
              ? { unjudgeable: o.reasons }
              : { diagnose: { observed: o.report.observed, excel: o.report.excelTotal } },
        ])
      )
      // 판정 기록을 먼저 남긴다 — 리포트 생성·발송이 실패해도 A~F 건수는 보존.
      await prisma.pipelineOperation.update({
        where: { id: op.id },
        data: { status, finishedAt: new Date(), counts: counts as never },
      })
      let sent = false
      try {
        const report = buildTodoReport({
          outcomes,
          now,
          slot,
          spaceId,
          reportedKeys: slot === 'pm' ? await reportedKeysToday(spaceId, now, op.id) : undefined,
          ackedKeys: await loadAckedKeys(spaceId, now),
        })
        sent = report
          ? await sendSpaceNotification({ spaceId, text: report.text, blocks: report.blocks })
          : false
        // 실제로 전달된 항목만 "보고됨" — 발송 실패·미설정이면 다음 회차에 다시 나온다.
        if (sent)
          await prisma.pipelineOperation.update({
            where: { id: op.id },
            data: { counts: { ...counts, reportedKeys: report!.shownKeys } as never },
          })
      } catch (err) {
        console.error(
          '[channel-orders-reconcile] 리포트 실패',
          spaceId,
          err instanceof Error ? err.message : err
        )
      }
      summary.push({ spaceId, channels: outcomes.length, status, sent })
    } catch (err) {
      console.error(
        '[channel-orders-reconcile] 실패',
        spaceId,
        err instanceof Error ? err.message : err
      )
      await prisma.pipelineOperation.update({
        where: { id: op.id },
        data: { status: 'FAILED', error: 'unknown', finishedAt: new Date() },
      })
      summary.push({ spaceId, channels: 0, status: 'FAILED', sent: false })
    }
  }
  return { spaces: summary }
}
