/**
 * 대사 순수 로직 — DB·Slack 없음.
 * 원본 3개: (가) 관측 행 (나) 일일 전수 조회 (다) 엑셀 DelOrder. 판정 A~E 와 수집 상태 게이트, 키 진단 리포트.
 */
import { isCancelled, keyPattern, normalizeOrderNumber } from './normalize'
import { kstMidnight, type MatchField, type MatchRule } from './types'

export type { MatchField, MatchRule }

export type ObsLine = {
  key: string
  orderId: string
  quantity: number
  status: string
  claimStatus: string | null
  paidAt: Date
  shippingDueAt: Date | null
  trackingNumber: string | null
  dispatchedAt: Date | null
  deliveryKind: string
  productName: string
  optionText?: string | null
  /** 별칭 사전으로 대응된 상품 대상('L:id'|'O:id'). 없으면 null */
  target: string | null
  /** 관측이 이 행을 마지막으로 본 시각 */
  lastSeenAt: Date
}
export type ScanLine = {
  key: string
  orderId: string
  quantity: number
  status: string
  paidAt: Date
}
export type ExcelOrder = {
  orderNumber: string
  quantity: number
  completed: boolean
  /** 항목별 대상('L:id'|'O:id'), 매칭 안 된 항목은 null */
  targets: Array<string | null>
  /** 이 채널로 연결된 주문인지(channelId) */
  channelLinked: boolean
  orderDate: Date
  /** 워크덱에 등록한 시각 — 마지막 채널 수집 뒤 등록이면 「채널 주문 없음」 판정을 다음 수집까지 미룬다 */
  createdAt?: Date
  /** 미리 채우기용 — 같은 주문 키 NORMAL 엑셀 주문의 배송 방식 */
  shippingMethodId?: string | null
}

const DAY = 86_400_000
const KST = 9 * 3_600_000
const kstDate = (d: Date) => new Date(d.getTime() + KST).toISOString().slice(0, 10)
export const ARRIVAL_GUARANTEE = 'ARRIVAL_GUARANTEE'

export const keyOf = (l: Pick<ObsLine, 'key' | 'orderId'>, f: MatchField): string =>
  normalizeOrderNumber(
    f === 'externalOrderId' ? l.orderId : f === 'externalLineKey' ? l.key : l.key.split(':')[0]
  )

/** 결제 후 영업일(토·일 제외, KST) 1일 뒤 시각. */
export function oneBusinessDayAfter(d: Date): Date {
  let t = d.getTime() + DAY
  for (;;) {
    const wd = new Date(t + KST).getUTCDay()
    if (wd !== 0 && wd !== 6) return new Date(t)
    t += DAY
  }
}

// ─── 수집 상태 게이트 ─────────────────────────────────────────────────────────

export type GateInput = {
  now: Date
  /** 최근 24시간 OBSERVE operation */
  recentObserve: Array<{ status: string }>
  cursor: { at: string; catchingUp: boolean } | null
  /** 가장 최근 FULL_SCAN operation(없으면 null) */
  lastScan: {
    status: string
    finishedAt: Date | null
    counts: {
      periodFrom?: string
      periodTo?: string
      structureOk?: boolean
      pagesRequested?: number
      pagesReceived?: number
    }
  } | null
  scanDays?: number
}

/** 비어 있으면 통과. 하나라도 있으면 그 채널은 "판정 불가". */
export function evaluateGate(g: GateInput): string[] {
  const r: string[] = []
  const now = g.now.getTime()
  if (g.recentObserve.some((o) => o.status === 'FAILED' || o.status === 'PARTIAL'))
    r.push('observe_failed_recent')
  if (!g.cursor || now - Date.parse(g.cursor.at) > 2 * 3_600_000) r.push('cursor_lag')
  if (!g.cursor || g.cursor.catchingUp) r.push('catching_up')
  const s = g.lastScan
  const days = g.scanDays ?? 7
  if (!s || !s.finishedAt || now - s.finishedAt.getTime() > DAY) r.push('scan_missing')
  else if (
    s.status !== 'SUCCEEDED' ||
    s.counts.structureOk !== true ||
    s.counts.pagesRequested !== s.counts.pagesReceived
  )
    r.push('scan_incomplete')
  else if (
    !s.counts.periodFrom ||
    !s.counts.periodTo ||
    Date.parse(s.counts.periodFrom) > now - days * DAY + 3_600_000 ||
    Date.parse(s.counts.periodTo) < now - DAY / 2
  )
    r.push('scan_period_short')
  return r
}

/** 판정 창 W = [KST 자정 기준 7일 전 00:00, 전수 조회 시작 시각). 대사 한 번의 모든 비교가 이 창 하나만 쓴다. */
export type JudgeWindow = { from: Date; to: Date }
export const judgeWindowFor = (scanStartedAt: Date, days = 7): JudgeWindow => ({
  from: new Date(kstMidnight(scanStartedAt) - days * DAY),
  to: scanStartedAt,
})

export type StatusCategory = 'CANCELLED' | 'SHIPPED' | 'OTHER'
/** 채널별 원문 상태를 취소 / 출고됨 / 그 외로만 나눈다 — 원문 상태 문자열 비교 금지. */
export function statusCategory(status: string, claimStatus?: string | null): StatusCategory {
  if (isCancelled({ channelStatus: status, claimStatus }) || /^C\d/i.test(status))
    return 'CANCELLED'
  if (/^N(30|40)$/i.test(status) || /DELIVER|DEPARTURE|DISPATCH|SHIPPED/i.test(status))
    return 'SHIPPED'
  return 'OTHER'
}

// ─── 판정 A~F ─────────────────────────────────────────────────────────────────

/** A 의 출처 — 배송 등록(엑셀) 대조인지, 수집(관측↔전수)끼리의 차이인지. */
export type FindingCode =
  | 'excel_missing_in_obs'
  | 'qty_lt_excel'
  | 'scan_vs_obs'
  | 'exchange'
  | 'return'
  | 'exchange_3pl'
  | 'return_3pl'
/** ref·note 는 기록용. 나머지는 Slack 할 일 리포트 표시용(분류에 쓰지 않음). */
export type Finding = {
  ref: string
  note: string
  /** judge 가 실제로 대조에 쓴 주문 키(매칭 규칙 기준) — 리포트 중복 제거용 */
  key?: string
  code?: FindingCode
  productName?: string
  paidAt?: Date
  dueAt?: Date
  registered?: number
  channelQty?: number
  /** X·R — 미리 채우기·표시용. lineKey = 첫 미등록(X)/해당(R) 줄의 상품주문 키 */
  lineKey?: string
  optionText?: string | null
  quantity?: number
  target?: string | null
  shippingMethodId?: string | null
}
/** F 는 정보(상태 시차) — 이상으로 세지 않는다. */
export type Verdict = {
  A: Finding[]
  B: Finding[]
  C: Finding[]
  D: Finding[]
  E: Finding[]
  F: Finding[]
  /** 교환 재발송 필요 */
  X: Finding[]
  /** 반품·N배송 교환 — 3PL 환불 등록 확인 */
  R: Finding[]
}

export const isExchangeClaim = (c: string | null) =>
  !!c && /^EXCHANGE/i.test(c) && !/REJECT/i.test(c)
export const isReturnClaim = (c: string | null) => !!c && /^RETURN/i.test(c) && !/REJECT/i.test(c)

export function judge(input: {
  now: Date
  window: JudgeWindow
  obs: ObsLine[]
  scan: ScanLine[]
  excel: ExcelOrder[]
  rule: MatchRule
  /** 마지막으로 성공한 채널 수집(OBSERVE) 시작 시각 */
  lastObservedAt?: Date | null
  /** 이 채널의 교환 DelOrder — 정규화한 원 주문번호별 수량 */
  exchanges?: Array<{ ref: string; qty: number }>
}): Verdict {
  const { now, window: W, rule } = input
  const inW = (d: Date) => d.getTime() >= W.from.getTime() && d.getTime() < W.to.getTime()
  // 관측: 결제일이 W 안이거나 미종결(결제일 무관). scan: 결제일이 W 안. 엑셀: 주문일이 W 의 KST 날짜 범위 안.
  const obs = input.obs.filter(
    (l) =>
      inW(l.paidAt) ||
      (!l.dispatchedAt && !isCancelled({ channelStatus: l.status, claimStatus: l.claimStatus }))
  )
  const scan = input.scan.filter((s) => inW(s.paidAt))
  const [d0, d1] = [kstDate(W.from), kstDate(W.to)]
  const excel = input.excel.filter((e) => {
    const d = kstDate(e.orderDate)
    return d >= d0 && d <= d1
  })
  const v: Verdict = { A: [], B: [], C: [], D: [], E: [], F: [], X: [], R: [] }
  const hours = (d: Date) => Math.max(0, Math.floor((now.getTime() - d.getTime()) / 3_600_000))

  // A (나)↔(가): 행 키 단위 + 행별 수량·상태 범주. 범주 차이는 관측이 scan 시작 전에 본 행이면 시차(F).
  const obsByKey = new Map(obs.map((l) => [l.key, l]))
  for (const s of scan) {
    const o = obsByKey.get(s.key)
    if (!o)
      v.A.push({ ref: s.orderId, note: '전수 조회에는 있으나 관측에 없음', code: 'scan_vs_obs' })
    else if (o.quantity !== s.quantity)
      v.A.push({
        ref: s.orderId,
        note: `수량 차이 관측 ${o.quantity} / 전수 ${s.quantity}`,
        code: 'scan_vs_obs',
      })
    else if (statusCategory(o.status, o.claimStatus) !== statusCategory(s.status)) {
      const note = `상태 범주 차이 ${statusCategory(o.status, o.claimStatus)} / ${statusCategory(s.status)}`
      if (o.lastSeenAt.getTime() < W.to.getTime())
        v.F.push({ ref: s.orderId, note: `${note} (관측이 전수 조회보다 먼저 본 시차)` })
      else v.A.push({ ref: s.orderId, note, code: 'scan_vs_obs' })
    }
  }

  // E 출고 지연
  const eligible = obs.filter(
    (l) =>
      l.deliveryKind !== ARRIVAL_GUARANTEE &&
      (inW(l.paidAt) ||
        (!l.dispatchedAt && !isCancelled({ channelStatus: l.status, claimStatus: l.claimStatus })))
  )
  for (const l of eligible) {
    if (
      !isCancelled({ channelStatus: l.status, claimStatus: l.claimStatus }) &&
      !l.trackingNumber &&
      !l.dispatchedAt &&
      l.shippingDueAt &&
      l.shippingDueAt < now
    )
      v.E.push({
        ref: l.orderId,
        note: `${l.productName} · 출고기한 ${hours(l.shippingDueAt)}시간 경과`,
        key: rule ? keyOf(l, rule.field) : normalizeOrderNumber(l.orderId),
        productName: l.productName,
        paidAt: l.paidAt,
        dueAt: l.shippingDueAt,
      })
  }

  claimFindings(input, v)

  if (!rule) {
    if (excel.length || eligible.length)
      v.C.push({ ref: '-', note: '매칭 키 규칙 미확정 — 엑셀 대조 불가' })
    return v
  }

  // 엑셀 주문 단위 그룹(분할·일대다 등록은 수량 합계)
  const groups = new Map<
    string,
    { qty: number; completed: boolean; targets: Array<string | null>; createdAt: number }
  >()
  for (const e of excel.filter((x) => x.channelLinked)) {
    const k = normalizeOrderNumber(e.orderNumber)
    const g = groups.get(k) ?? { qty: 0, completed: true, targets: [], createdAt: 0 }
    g.qty += e.quantity
    g.createdAt = Math.max(g.createdAt, e.createdAt?.getTime() ?? 0)
    g.completed &&= e.completed
    g.targets.push(...e.targets)
    groups.set(k, g)
  }
  const groupBy = (ls: ObsLine[]) => {
    const m = new Map<string, ObsLine[]>()
    for (const l of ls) {
      const k = keyOf(l, rule.field)
      m.set(k, [...(m.get(k) ?? []), l])
    }
    return m
  }
  // B 후보는 판정 범위(obs)만. 엑셀 짝 찾기는 로드된 관측 전체(30일) — 결제가 W 직전이고 이미 출고된 주문이
  // 범위 필터에서 빠져 「엑셀에는 있으나 관측에 없음」으로 잘못 잡히지 않게.
  const obsGroups = groupBy(obs)
  const allObsGroups = groupBy(input.obs)

  for (const [k, g] of groups) {
    const lines = allObsGroups.get(k)
    if (!lines) {
      // 마지막 채널 수집 뒤에 등록한 주문은 채널이 아직 안 읽었을 수 있다 — 다음 수집까지 판정 보류.
      if (input.lastObservedAt && g.createdAt >= input.lastObservedAt.getTime()) continue
      v.A.push({
        ref: k,
        note: '엑셀에는 있으나 관측에 없음',
        key: k,
        code: 'excel_missing_in_obs',
        registered: g.qty,
      })
      continue
    }
    const live = lines.filter(
      (l) => !isCancelled({ channelStatus: l.status, claimStatus: l.claimStatus })
    )
    if (live.length < lines.length && !g.completed) {
      v.D.push({
        ref: lines[0].orderId,
        note: '채널 취소 — 엑셀 미완료 묶음에 남아 있음',
        key: k,
        productName: lines[0].productName,
        paidAt: lines[0].paidAt,
      })
    }
    if (live.length === 0) continue
    const obsQty = live.reduce((n, l) => n + l.quantity, 0)
    if (obsQty < g.qty)
      v.A.push({
        ref: lines[0].orderId,
        note: `수량 합계 관측 ${obsQty} < 엑셀 ${g.qty}`,
        key: k,
        code: 'qty_lt_excel',
        productName: live[0].productName,
        paidAt: live[0].paidAt,
        registered: g.qty,
        channelQty: obsQty,
      })
    else if (obsQty > g.qty)
      v.C.push({ ref: lines[0].orderId, note: `수량 합계 관측 ${obsQty} > 엑셀 ${g.qty}` })
    else {
      const ot = live.map((l) => l.target)
      const sameSet =
        ot.every(Boolean) &&
        g.targets.every(Boolean) &&
        [...new Set(ot)].sort().join() === [...new Set(g.targets)].sort().join()
      if (!sameSet) v.C.push({ ref: lines[0].orderId, note: '상품 대응 불가 또는 모호' })
    }
  }

  // B 엑셀 등록 누락 후보
  // W 밖(예전 주문일) 등록도 「등록됨」으로 본다 — 미종결로 남은 오래된 관측 행의 B 오탐 방지.
  const registeredKeys = new Set(
    input.excel.filter((x) => x.channelLinked).map((x) => normalizeOrderNumber(x.orderNumber))
  )
  for (const [k, lines] of obsGroups) {
    if (groups.has(k) || registeredKeys.has(k)) continue
    const live = lines.filter(
      (l) =>
        l.deliveryKind !== ARRIVAL_GUARANTEE &&
        !isCancelled({ channelStatus: l.status, claimStatus: l.claimStatus })
    )
    if (!live.length) continue
    const first = live.reduce((a, b) => (a.paidAt < b.paidAt ? a : b))
    if (oneBusinessDayAfter(first.paidAt) <= now)
      v.B.push({
        ref: first.orderId,
        note: `${first.productName} · 결제 후 ${hours(first.paidAt)}시간`,
        key: k,
        productName: first.productName,
        paidAt: first.paidAt,
      })
  }
  return v
}

/**
 * X·R — 30일 전체 관측(W 필터 전) 기준. 교환은 상품주문 줄 단위 + 수량으로 짝(교환 DelOrder)을 확인한다.
 * ponytail: 같은 줄의 두 번째 교환(재교환)은 첫 교환 등록 수량에 가려진다. 생기면 claimId 수집을 추가한다.
 */
function claimFindings(
  input: {
    obs: ObsLine[]
    excel: ExcelOrder[]
    rule: MatchRule
    exchanges?: Array<{ ref: string; qty: number }>
  },
  v: Verdict
) {
  const { rule } = input
  const qtyByRef = new Map<string, number>()
  for (const e of input.exchanges ?? []) qtyByRef.set(e.ref, (qtyByRef.get(e.ref) ?? 0) + e.qty)
  const keyFor = (l: ObsLine) => (rule ? keyOf(l, rule.field) : normalizeOrderNumber(l.orderId))
  const live = input.obs
    .filter((l) => !isCancelled({ channelStatus: l.status, claimStatus: l.claimStatus }))
    .sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime() || a.key.localeCompare(b.key))
  const shipMethod = (k: string) =>
    input.excel.find((e) => normalizeOrderNumber(e.orderNumber) === k)?.shippingMethodId ?? null
  const base = (l: ObsLine, k: string, code: FindingCode, note: string): Finding => ({
    ref: l.orderId,
    note,
    key: k,
    lineKey: l.key,
    code,
    productName: l.productName,
    optionText: l.optionText ?? null,
    quantity: l.quantity,
    target: l.target,
    paidAt: l.paidAt,
    shippingMethodId: shipMethod(k),
  })

  // 교환 줄: 주문(orderId)별 교환 줄 수 — 주문번호 입력 짝은 줄이 하나뿐일 때만 인정
  const exLines = live.filter(
    (l) => isExchangeClaim(l.claimStatus) && l.deliveryKind !== ARRIVAL_GUARANTEE
  )
  const perOrder = new Map<string, number>()
  for (const l of exLines) {
    const o = normalizeOrderNumber(l.orderId)
    perOrder.set(o, (perOrder.get(o) ?? 0) + 1)
  }
  const done = new Set<string>()
  for (const l of exLines) {
    const k = keyFor(l)
    if (done.has(k)) continue
    const lineRef = normalizeOrderNumber(l.key)
    let matched = qtyByRef.get(lineRef) ?? 0
    if (matched < l.quantity) {
      const o = normalizeOrderNumber(l.orderId)
      if (perOrder.get(o) === 1) {
        matched = Math.max(
          matched,
          qtyByRef.get(o) ?? 0,
          qtyByRef.get(normalizeOrderNumber(l.key.split(':')[0])) ?? 0
        )
      }
    }
    if (matched >= l.quantity) continue
    done.add(k)
    v.X.push({
      ...base(l, k, 'exchange', `${l.productName} · 교환 재발송 미등록`),
      quantity: l.quantity - matched,
      registered: matched,
      channelQty: l.quantity,
    })
  }

  const rDone = new Set<string>()
  for (const l of live) {
    const nb = l.deliveryKind === ARRIVAL_GUARANTEE
    const is3pl = isExchangeClaim(l.claimStatus) && nb
    const isReturn = isReturnClaim(l.claimStatus)
    if (!is3pl && !isReturn) continue
    const k = keyFor(l)
    if (rDone.has(k)) continue
    rDone.add(k)
    // N배송 반품은 위킵에 자동으로 넘어가지 않는다 — 관리자가 위킵에 반품 처리를 직접 요청해야 한다.
    if (is3pl) v.R.push(base(l, k, 'exchange_3pl', 'N배송 교환'))
    else if (nb) v.R.push(base(l, k, 'return_3pl', 'N배송 반품'))
    else v.R.push(base(l, k, 'return', '반품 클레임'))
  }
}

export const counts = (v: Verdict) => ({
  A: v.A.length,
  B: v.B.length,
  C: v.C.length,
  D: v.D.length,
  E: v.E.length,
  F: v.F.length,
  X: v.X.length,
  R: v.R.length,
})

// ─── 키 진단 리포트 ───────────────────────────────────────────────────────────

export type DiagnoseReport = {
  observed: number
  excelTotal: number
  excelLinked: number
  excelUnlinked: number
  obsPatterns: Array<{ pattern: string; count: number }>
  excelPatterns: Array<{ pattern: string; count: number }>
  matchRates: Array<{ field: MatchField; matched: number; total: number }>
}

const top = (m: Map<string, number>, n = 5) =>
  [...m]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([pattern, count]) => ({ pattern, count }))

/** 주문번호 원문·개인정보를 담지 않는다 — 패턴과 건수·일치율만. */
export function diagnose(input: {
  obs: ObsLine[]
  excel: Array<Pick<ExcelOrder, 'orderNumber' | 'channelLinked'>>
}): DiagnoseReport {
  const { obs, excel } = input
  const count = (vals: string[]) => {
    const m = new Map<string, number>()
    for (const v of vals) m.set(keyPattern(v), (m.get(keyPattern(v)) ?? 0) + 1)
    return top(m)
  }
  const excelSet = new Set(excel.map((e) => normalizeOrderNumber(e.orderNumber)))
  const fields: MatchField[] = ['externalOrderId', 'externalLineKey', 'lineKeyOrderPart']
  return {
    observed: obs.length,
    excelTotal: excel.length,
    excelLinked: excel.filter((e) => e.channelLinked).length,
    excelUnlinked: excel.filter((e) => !e.channelLinked).length,
    obsPatterns: count(obs.map((l) => l.orderId)),
    excelPatterns: count(excel.map((e) => e.orderNumber)),
    matchRates: fields.map((field) => {
      const vals = [...new Set(obs.map((l) => keyOf(l, field)))]
      return { field, total: vals.length, matched: vals.filter((x) => excelSet.has(x)).length }
    }),
  }
}
