/** 채널 주문 대조 화면 데이터 — Slack 리포트와 같은 판정·묶음(collectTodos)을 그 자리에서 계산하고, 줄 상세는 ChannelOrderLine 에서 읽는다(PII 없음). */
import { prisma } from '@/lib/prisma'
import { keyOf, statusCategory, type StatusCategory } from './reconcile'
import { normalizeOrderNumber } from './normalize'
import {
  GROUPS,
  REASON_KO,
  ackKeyOf,
  ackSkipKeys,
  collectTodos,
  loadAcks,
  loadFulfillPreview,
  loadSettings,
  reconcileChannel,
  type ChannelOutcome,
  type GroupId,
  type Item,
} from './reconcile-run'
import type { PreviewSummary } from './fulfill-candidates'
import { parseMatchRule, type MatchRule } from './types'

export type LineView = {
  productName: string
  optionText: string | null
  quantity: number
  paidAt: string
  category: StatusCategory
  rawStatus: string
  hasTracking: boolean
  dispatchedAt: string | null
}
export type RowView = {
  fullKey: string
  channelId: string
  channel: string
  adminUrl: string | null
  orderKey: string
  ref: string
  productName: string | null
  paidAt: string | null
  dueAt: string | null
  overdueAt: string | null
  code: string | null
  registered: number | null
  channelQty: number | null
  /** X·R 미리 채우기 값 — 개인정보 없음 */
  lineKey: string | null
  optionText: string | null
  quantity: number | null
  /** 별칭이 단일 옵션('O:id')일 때만 — 회수 상품 후보 */
  optionId: string | null
  shippingMethodId: string | null
  lines: LineView[]
}
export type AckView = {
  id: string
  channelId: string
  channel: string
  orderRef: string
  productName: string | null
  group: string
  reason: string
  memo: string | null
  createdAt: string
}
export type ChannelNote = {
  channelId: string
  channel: string
  kind: 'unjudgeable' | 'diagnose' | 'failed'
  text: string
}
export type PreviewView = PreviewSummary & { channelId: string; channel: string }
export type TodoView = {
  now: string
  hasChannels: boolean
  channels: Array<{ id: string; name: string }>
  notes: ChannelNote[]
  /** 채널 필터 적용 후 묶음별 전체 건수(묶음 필터 무관) — 칩 숫자 */
  counts: Record<GroupId, number>
  groups: Array<{ id: GroupId; title: string; items: RowView[] }>
  acked: AckView[]
  /** 자동 등록 미리보기 — 판정 가능한 채널만 */
  preview: PreviewView[]
}
export type TodoFilter = { group?: string; channel?: string }

type LineRow = {
  channelId: string
  externalLineKey: string
  externalOrderId: string
  productName: string
  optionText: string | null
  quantity: number
  paidAt: Date
  channelStatus: string
  claimStatus: string | null
  trackingNumber: string | null
  dispatchedAt: Date | null
}
type AckRow = {
  id: string
  channelId: string
  orderKey: string
  orderRef: string
  productName: string | null
  group: string
  reason: string
  memo: string | null
  createdAt: Date
}
export type Outcome = ChannelOutcome | { mode: 'failed'; channel: string; channelId: string }

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null)
const GROUP_IDS = new Set<string>(GROUPS.map((g) => g.id))

/** 줄이 속한 대조 키 — judge 와 같은 규칙(규칙 없으면 주문번호 정규화). */
export const lineKey = (
  l: Pick<LineRow, 'externalLineKey' | 'externalOrderId'>,
  rule: MatchRule
) =>
  rule
    ? keyOf({ key: l.externalLineKey, orderId: l.externalOrderId }, rule.field)
    : normalizeOrderNumber(l.externalOrderId)

/** DB 입력 → 화면 데이터. 순수 함수(테스트 대상). */
export function buildTodoView(input: {
  now: Date
  outcomes: Outcome[]
  rules: Map<string, MatchRule>
  acks: AckRow[]
  lines: LineRow[]
  filter?: TodoFilter
  preview?: PreviewView[]
}): TodoView {
  const { now, outcomes, rules, acks, lines } = input
  const channelIds = new Set(outcomes.map((o) => o.channelId))
  // 잘못된 값·다른 Space 채널은 무시
  const chFilter =
    input.filter?.channel && channelIds.has(input.filter.channel) ? input.filter.channel : null
  const grFilter =
    input.filter?.group && GROUP_IDS.has(input.filter.group) ? input.filter.group : null

  const real = outcomes.filter((o): o is ChannelOutcome => o.mode !== 'failed')
  const skipKeys = ackSkipKeys(acks)
  const { groups, suppressed } = collectTodos(real, { skipKeys })

  const byLine = new Map<string, LineRow[]>()
  for (const l of lines) {
    const k = `${l.channelId}|${lineKey(l, rules.get(l.channelId) ?? null)}`
    byLine.set(k, [...(byLine.get(k) ?? []), l])
  }
  const row = (it: Item): RowView => ({
    fullKey: it.fullKey,
    channelId: it.channelId,
    channel: it.channel,
    adminUrl: it.adminUrl ?? null,
    orderKey: it.f.key ?? normalizeOrderNumber(it.f.ref),
    ref: it.f.ref,
    productName: it.f.productName ?? null,
    paidAt: iso(it.f.paidAt),
    dueAt: iso(it.f.dueAt),
    overdueAt: iso(it.overdue),
    code: it.f.code ?? null,
    registered: it.f.registered ?? null,
    channelQty: it.f.channelQty ?? null,
    lineKey: it.f.lineKey ?? null,
    optionText: it.f.optionText ?? null,
    quantity: it.f.quantity ?? null,
    optionId: it.f.target?.startsWith('O:') ? it.f.target.slice(2) : null,
    shippingMethodId: it.f.shippingMethodId ?? null,
    // 채널 행이 없는 항목(excel_missing_in_obs)은 줄 상세가 없다
    lines: (it.f.code === 'excel_missing_in_obs' ? [] : (byLine.get(it.fullKey) ?? []))
      .sort(
        (a, b) =>
          a.paidAt.getTime() - b.paidAt.getTime() ||
          a.externalLineKey.localeCompare(b.externalLineKey)
      )
      .map((l) => ({
        productName: l.productName,
        optionText: l.optionText,
        quantity: l.quantity,
        paidAt: l.paidAt.toISOString(),
        category: statusCategory(l.channelStatus, l.claimStatus),
        rawStatus: l.claimStatus ? `${l.channelStatus} / ${l.claimStatus}` : l.channelStatus,
        // 송장번호 원문은 내려보내지 않는다 — 유무만
        hasTracking: !!l.trackingNumber,
        dispatchedAt: iso(l.dispatchedAt),
      })),
  })
  const inCh = (channelId: string) => !chFilter || channelId === chFilter

  const counts = Object.fromEntries(
    GROUPS.map((g) => [
      g.id,
      groups.find((x) => x.id === g.id)!.items.filter((i) => inCh(i.channelId)).length,
    ])
  ) as Record<GroupId, number>

  const notes: ChannelNote[] = outcomes
    .filter((o) => inCh(o.channelId))
    .flatMap((o): ChannelNote[] => {
      const base = { channelId: o.channelId, channel: o.channel }
      if (o.mode === 'unjudgeable')
        return [
          {
            ...base,
            kind: 'unjudgeable',
            text: `지금은 확인할 수 없습니다(${[...new Set(o.reasons.map((r) => REASON_KO[r] ?? r))].join(', ')}).`,
          },
        ]
      if (o.mode === 'diagnose') return [{ ...base, kind: 'diagnose', text: '판정 전(키 진단 중)' }]
      if (o.mode === 'failed')
        return [{ ...base, kind: 'failed', text: '확인 실패 — 잠시 뒤 다시 열어 주세요.' }]
      return []
    })

  // 처리 완료 구역 = 지금도 후보인데 처리 완료로 숨겨진 주문 + 그 ack 행
  const ackByKey = new Map(acks.map((a) => [`${a.channelId}|${a.orderKey}`, a]))
  const acked: AckView[] = suppressed
    .filter((s) => inCh(s.item.channelId))
    .flatMap((s) => {
      const a = ackByKey.get(
        `${s.item.channelId}|${ackKeyOf(s.group, s.item.f.key ?? normalizeOrderNumber(s.item.f.ref))}`
      )
      return a
        ? [
            {
              id: a.id,
              channelId: a.channelId,
              channel: s.item.channel,
              orderRef: a.orderRef,
              productName: a.productName,
              group: s.group,
              reason: a.reason,
              memo: a.memo,
              createdAt: a.createdAt.toISOString(),
            },
          ]
        : []
    })

  return {
    now: now.toISOString(),
    hasChannels: outcomes.length > 0,
    channels: outcomes.map((o) => ({ id: o.channelId, name: o.channel })),
    notes,
    counts,
    groups: groups
      .filter((g) => !grFilter || g.id === grFilter)
      .map((g) => ({
        id: g.id,
        title: g.title,
        items: g.items.filter((i) => inCh(i.channelId)).map(row),
      })),
    acked,
    preview: (input.preview ?? []).filter((p) => inCh(p.channelId)),
  }
}

export async function loadTodoView(
  spaceId: string,
  now: Date,
  filter?: TodoFilter
): Promise<TodoView> {
  const settings = await loadSettings(spaceId)
  const outcomes: Outcome[] = await Promise.all(
    settings.map((s) =>
      reconcileChannel(s, now).catch((err): Outcome => {
        console.error(
          '[channel-orders-todo] 채널 판정 실패',
          s.channelId,
          err instanceof Error ? err.message : err
        )
        return {
          mode: 'failed',
          channel: `${s.channel.name}(${s.adapter})`,
          channelId: s.channelId,
        }
      })
    )
  )
  const acks = await loadAcks(spaceId, now)
  const only = settings.some((s) => s.channelId === filter?.channel) ? filter!.channel : null
  // 수집 상태가 정상이라 판정한 채널만(채널 필터가 있으면 그 채널만). 미리보기 실패가 할 일 화면을 막지 않는다.
  const preview = (
    await Promise.all(
      settings.map(async (s) => {
        const o = outcomes.find((x) => x.channelId === s.channelId)
        if (o?.mode !== 'judge' || (only && s.channelId !== only)) return []
        try {
          const summary = await loadFulfillPreview(s, now)
          return [{ ...summary, channelId: s.channelId, channel: o.channel }]
        } catch (err) {
          console.error(
            '[channel-orders-todo] 미리보기 실패',
            s.channelId,
            err instanceof Error ? err.message : err
          )
          return []
        }
      })
    )
  ).flat()
  const rules = new Map(settings.map((s) => [s.channelId, parseMatchRule(s.matchKeyRule)]))
  // 줄 상세는 화면에 나올 주문(처리 완료 포함)만 읽는다.
  const { groups, suppressed } = collectTodos(
    outcomes.filter((o): o is ChannelOutcome => o.mode !== 'failed'),
    { skipKeys: ackSkipKeys(acks) }
  )
  const items = [...groups.flatMap((g) => g.items), ...suppressed.map((s) => s.item)].filter(
    (i) => i.f.code !== 'excel_missing_in_obs'
  )
  const lines = items.length
    ? await prisma.channelOrderLine.findMany({
        where: {
          spaceId,
          channelId: { in: [...new Set(items.map((i) => i.channelId))] },
          externalOrderId: { in: [...new Set(items.map((i) => i.f.ref))] },
        },
        select: {
          channelId: true,
          externalLineKey: true,
          externalOrderId: true,
          productName: true,
          optionText: true,
          quantity: true,
          paidAt: true,
          channelStatus: true,
          claimStatus: true,
          trackingNumber: true,
          dispatchedAt: true,
        },
      })
    : []
  return buildTodoView({ now, outcomes, rules, acks, lines, filter, preview })
}
