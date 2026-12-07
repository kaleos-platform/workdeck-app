/**
 * 어드민 「유료 고객」 지표 — 시점 T 에 유료인 Space 판정(순수 함수).
 * 정의·근거: docs/superpowers/plans/2026-12-07-admin-paid-customers-metric.md
 *
 * T 에 유료 ⇔
 *  1. PAID(amount>0) 청구가 T 를 덮음 (periodStart <= T < periodEnd), 또는
 *  2. 갱신 결과 대기 유예: 구독이 지금 ACTIVE/PAST_DUE·면제 아님·ACTIVE item 있음이고
 *     currentPeriodEnd <= T < currentPeriodEnd + 7일, periodEnd = currentPeriodEnd 인 PAID 청구가 있음.
 * "지금" 기준은 현재 면제(exemptFlag) 구독의 Space 를 뺀다(MRR 과 맞춤).
 */

const DAY_MS = 24 * 60 * 60 * 1000
const KST_OFFSET_MS = 9 * 60 * 60 * 1000
export const RENEWAL_GRACE_MS = 7 * DAY_MS

export interface PaidChargeRow {
  spaceId: string
  periodStart: Date
  periodEnd: Date
}

export interface SubscriptionRow {
  spaceId: string
  status: string
  exemptFlag: boolean
  currentPeriodEnd: Date | null
  hasActiveItem: boolean
}

export interface PaidCustomerDelta {
  currentSpaceIds: string[]
  previousCount: number
  newCount: number
  churnedCount: number
  delta: number
}

// 이번 달 1일 00:00 KST (UTC Date)
export function kstMonthStart(now: Date): Date {
  const kst = new Date(now.getTime() + KST_OFFSET_MS)
  return new Date(Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), 1) - KST_OFFSET_MS)
}

export function paidSpaceIdsAt(
  t: Date,
  charges: PaidChargeRow[],
  subs: SubscriptionRow[],
  opts: { excludeExempt: boolean }
): Set<string> {
  const at = t.getTime()
  const paid = new Set<string>()
  for (const c of charges) {
    if (c.periodStart.getTime() <= at && at < c.periodEnd.getTime()) paid.add(c.spaceId)
  }
  for (const s of subs) {
    if (paid.has(s.spaceId) || !s.currentPeriodEnd) continue
    if (s.status !== 'ACTIVE' && s.status !== 'PAST_DUE') continue
    if (s.exemptFlag || !s.hasActiveItem) continue
    const end = s.currentPeriodEnd.getTime()
    if (at < end || at >= end + RENEWAL_GRACE_MS) continue
    if (charges.some((c) => c.spaceId === s.spaceId && c.periodEnd.getTime() === end)) {
      paid.add(s.spaceId)
    }
  }
  if (opts.excludeExempt) {
    for (const s of subs) if (s.exemptFlag) paid.delete(s.spaceId)
  }
  return paid
}

export function paidCustomerDelta(
  now: Date,
  charges: PaidChargeRow[],
  subs: SubscriptionRow[]
): PaidCustomerDelta {
  const lastMonthEnd = new Date(kstMonthStart(now).getTime() - 1)
  const current = paidSpaceIdsAt(now, charges, subs, { excludeExempt: true })
  const previous = paidSpaceIdsAt(lastMonthEnd, charges, subs, { excludeExempt: false })
  const newCount = [...current].filter((id) => !previous.has(id)).length
  const churnedCount = [...previous].filter((id) => !current.has(id)).length
  return {
    currentSpaceIds: [...current],
    previousCount: previous.size,
    newCount,
    churnedCount,
    delta: newCount - churnedCount,
  }
}
