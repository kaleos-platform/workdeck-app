/**
 * 자동 등록 그림자 판정(순수 로직, 읽기 전용) — 자동 등록을 켰다면 무엇을 만들었을지 보고
 * 사람이 실제 등록한 것과 옵션×수량으로 비교한다. DelOrder 생성·외부 쓰기 없음, PII 없음.
 */
import { normalizeOrderNumber } from './normalize'
import {
  ARRIVAL_GUARANTEE,
  isExchangeClaim,
  isReturnClaim,
  keyOf,
  oneBusinessDayAfter,
  statusCategory,
} from './reconcile'
import { kstMidnight, type Adapter, type MatchRule } from './types'

const DAY = 86_400_000
const SAMPLE_MAX = 10

export type Part = { optionId: string; quantity: number }
export type FulfillLine = {
  key: string
  orderId: string
  status: string
  claimStatus: string | null
  paidAt: Date
  trackingNumber: string | null
  dispatchedAt: Date | null
  deliveryKind: string
  /** 줄 전체(수량 반영) 출고 옵션×수량. 상품 연결이 없으면 null */
  parts: Part[] | null
}
export type ManualOrder = {
  id: string
  orderNumber: string | null
  channelLinked: boolean
  orderDate: Date
  /** 연결 안 된 품목이 하나라도 있으면 null */
  parts: Part[] | null
}

export type HoldReason =
  | 'arrival_guarantee'
  | 'cancelled'
  | 'claim'
  | 'unmatched_product'
  | 'registered_manual'
  | 'dispatched'
export type Compare = 'agree' | 'merged_manual' | 'mismatch' | 'missing_manual' | 'unverified'
export type PreviewUnit = {
  unitKey: string
  orderRef: string
  status: 'ready' | HoldReason
  /** 비교 대상이 아니면 null */
  compare: Compare | null
  reason: string | null
}
export type PreviewSummary = {
  /** 판정한 배송 단위 수(N배송만 있는 주문 제외) */
  total: number
  ready: number
  holds: Partial<Record<HoldReason, number>>
  agree: number
  /** 여러 박스를 주문번호 하나로 묶어 등록했고 합이 같음 */
  merged_manual: number
  mismatch: number
  missing_manual: number
  unverified: number
  samples: Array<{ unitKey: string; orderRef: string; reason: string }>
}

const PREFIX: Record<Adapter, string> = { naver: 'N', coupang: 'C', cafe24: 'S' }

/** 배송 단위 = 네이버·카페24 주문번호, 쿠팡 shipmentBoxId(줄 키 `boxId:vendorItemId`). */
const unitIdOf = (adapter: Adapter, l: FulfillLine) =>
  adapter === 'coupang' ? l.key.split(':')[0] : l.orderId

const cancelled = (l: FulfillLine) =>
  l.claimStatus !== 'PARTIAL_CANCEL' && statusCategory(l.status, l.claimStatus) === 'CANCELLED'
const claimed = (l: FulfillLine) =>
  l.claimStatus === 'PARTIAL_CANCEL' ||
  isExchangeClaim(l.claimStatus) ||
  isReturnClaim(l.claimStatus) ||
  /RETURN|EXCHANGE|^[RE]\d/i.test(l.status)
const shipped = (l: FulfillLine) =>
  !!l.dispatchedAt || !!l.trackingNumber || statusCategory(l.status, l.claimStatus) === 'SHIPPED'

const sum = (parts: Part[]) => {
  const m = new Map<string, number>()
  for (const p of parts) m.set(p.optionId, (m.get(p.optionId) ?? 0) + p.quantity)
  return m
}
const joined = (list: Array<{ parts: Part[] | null }>): Part[] | null =>
  list.every((x) => x.parts) ? list.flatMap((x) => x.parts!) : null
const sameParts = (a: Part[], b: Part[]) => {
  const [x, y] = [sum(a), sum(b)]
  return x.size === y.size && [...x].every(([k, q]) => y.get(k) === q)
}

export function planFulfillment(input: {
  adapter: Adapter
  rule: MatchRule
  lines: FulfillLine[]
  manual: ManualOrder[]
  now: Date
}): { units: PreviewUnit[]; summary: PreviewSummary } {
  const { adapter, rule, now } = input
  const from = kstMidnight(now) - 7 * DAY

  const byUnit = new Map<string, FulfillLine[]>()
  for (const l of input.lines) {
    const id = unitIdOf(adapter, l)
    byUnit.set(id, [...(byUnit.get(id) ?? []), l])
  }
  const grouped = [...byUnit].map(([id, lines]) => {
    const own = lines.filter((l) => l.deliveryKind !== ARRIVAL_GUARANTEE)
    const live = own.filter((l) => !cancelled(l))
    const paidAt = new Date(Math.min(...(own.length ? own : lines).map((l) => l.paidAt.getTime())))
    return {
      unitKey: `WD-${PREFIX[adapter]}-${id}`,
      orderRef: lines[0].orderId,
      keys: new Set<string>(rule ? own.map((l) => normalizeOrderNumber(keyOf(l, rule.field))) : []),
      own,
      live,
      paidAt,
      parts: live.length ? joined(live) : null,
    }
  })
  // 판정 대상만 남긴다 — 번호를 나눠 가지는 박스는 결제 시각이 같아 함께 남거나 함께 빠진다.
  const all = grouped.filter(
    (u) => u.paidAt.getTime() >= from && oneBusinessDayAfter(u.paidAt) <= now
  )
  const byNumber = new Map<string, ManualOrder[]>()
  for (const m of input.manual) {
    if (!m.orderNumber) continue
    const k = normalizeOrderNumber(m.orderNumber)
    byNumber.set(k, [...(byNumber.get(k) ?? []), m])
  }

  // 사람 등록 주문 → 주문번호가 걸리는 배송 단위들. 같은 번호를 여러 박스가 나눠 가질 수 있다.
  const linked = new Map<string, ManualOrder[]>()
  const sharers = new Map<string, number>()
  for (const u of all) {
    const found = [...u.keys].flatMap((k) => byNumber.get(k) ?? [])
    linked.set(u.unitKey, found)
    for (const m of found) sharers.set(m.id, (sharers.get(m.id) ?? 0) + 1)
  }
  // 나눠 가진 번호는 박스마다 똑같은 등록 하나씩을 먼저 가져간다.
  const used = new Set<string>()
  const taken = new Map<string, ManualOrder>()
  for (const u of all) {
    const found = linked.get(u.unitKey)!
    if (!u.parts || !found.some((m) => sharers.get(m.id)! > 1)) continue
    const hit = found.find(
      (m) => m.channelLinked && !used.has(m.id) && m.parts && sameParts(u.parts!, m.parts)
    )
    if (hit) {
      used.add(hit.id)
      taken.set(u.unitKey, hit)
    }
  }
  // 주문번호 규칙의 쿠팡: 사람은 주문 하나를 한 건으로 등록한다 — 박스 합이 그 한 건과 같으면 묶음 등록.
  const merged = new Set<string>()
  if (adapter === 'coupang' && rule?.field === 'externalOrderId') {
    for (const [id, n] of sharers) {
      if (n < 2 || used.has(id)) continue
      const boxes = all.filter(
        (u) => u.live.length && linked.get(u.unitKey)!.some((m) => m.id === id)
      )
      const only = boxes.length > 1 && boxes.every((u) => linked.get(u.unitKey)!.length === 1)
      if (!only) continue
      const m = linked.get(boxes[0].unitKey)![0]
      const total = joined(boxes)
      if (m.channelLinked && m.parts && total && sameParts(total, m.parts))
        for (const u of boxes) merged.add(u.unitKey)
    }
  }
  const noNumber = input.manual.filter((m) => !m.orderNumber && m.orderDate.getTime() >= from)

  /** 이 단위 몫의 등록 — 다른 박스가 이미 가져간 등록은 빠진다. */
  const mineOf = (unitKey: string) => {
    const hit = taken.get(unitKey)
    return hit ? [hit] : linked.get(unitKey)!.filter((m) => !used.has(m.id))
  }
  const compareOf = (u: (typeof all)[number]): [Compare, string | null] | null => {
    if (!rule) return ['unverified', '주문번호 대조 규칙이 아직 없음']
    if (merged.has(u.unitKey)) return ['merged_manual', null]
    const mine = mineOf(u.unitKey)
    if (!mine.length) return null
    if (mine.some((m) => !m.channelLinked)) return ['unverified', '워크덱 등록에 판매채널이 없음']
    if (!u.parts) return ['unverified', '채널 상품이 워크덱 상품에 연결 안 됨']
    const theirs = joined(mine)
    if (!theirs) return ['unverified', '워크덱 등록 품목이 상품에 연결 안 됨']
    if (sameParts(u.parts, theirs)) return ['agree', null]
    const partial = u.own.length > u.live.length
    return ['mismatch', partial ? '일부 취소된 주문 — 등록 내용과 다름' : '상품·수량이 다름']
  }

  const units: PreviewUnit[] = []
  for (const u of all) {
    const hold: HoldReason | null = !u.own.length
      ? 'arrival_guarantee'
      : !u.live.length
        ? 'cancelled'
        : u.live.some(claimed)
          ? 'claim'
          : !u.parts
            ? 'unmatched_product'
            : null
    const found = u.live.length ? compareOf(u) : null
    const registered = mineOf(u.unitKey).length > 0
    const status =
      hold ?? (registered ? 'registered_manual' : u.live.every(shipped) ? 'dispatched' : 'ready')
    // 사람 등록이 없을 때 「미등록」은 자동으로 만들었을 단위만(출고 여부 무관).
    // 주문번호 없는 등록 중 옵션×수량이 똑같은 것이 있으면 그 등록일 수 있어 비교 불가.
    let [compare, reason]: [Compare | null, string | null] = found ?? [null, null]
    if (!found && !hold && !registered) {
      const maybe = noNumber.some((m) => m.parts && sameParts(u.parts!, m.parts))
      compare = maybe ? 'unverified' : 'missing_manual'
      if (maybe) reason = '주문번호 없이 등록한 같은 내용의 배송이 있음'
    }
    units.push({ unitKey: u.unitKey, orderRef: u.orderRef, status, compare, reason })
  }

  const summary: PreviewSummary = {
    total: units.filter((u) => u.status !== 'arrival_guarantee').length,
    ready: units.filter((u) => u.status === 'ready').length,
    holds: {},
    agree: 0,
    merged_manual: 0,
    mismatch: 0,
    missing_manual: 0,
    unverified: 0,
    samples: [],
  }
  for (const u of units) {
    if (u.status !== 'ready') summary.holds[u.status] = (summary.holds[u.status] ?? 0) + 1
    if (u.compare) summary[u.compare]++
  }
  summary.samples = (['mismatch', 'unverified'] as const)
    .flatMap((c) => units.filter((u) => u.compare === c))
    .slice(0, SAMPLE_MAX)
    .map((u) => ({ unitKey: u.unitKey, orderRef: u.orderRef, reason: u.reason! }))
  return { units, summary }
}
