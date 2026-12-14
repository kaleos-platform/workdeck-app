/**
 * 운영 어드민 대시보드 지표 — 전부 Prisma count/groupBy/aggregate로 해결(Supabase 페이지네이션 호출 없음).
 * VAT 주의: BillingCharge.amount는 VAT 포함, priceSnapshot/monthlyPrice는 공급가.
 * MRR/ARR은 공급가를 primary로 반환하고 VAT 포함액은 calcAmounts()로 파생한다(직접 ×1.1 금지).
 */
import 'server-only'
import { prisma } from '@/lib/prisma'
import { calcAmounts } from '@/lib/billing/pricing'
import { kstMonthStart, paidCustomerDelta, RENEWAL_GRACE_MS } from '@/lib/admin/paid-customers'

export interface AdminMetrics {
  newUsers7d: number
  totalUsers: number
  // 유료 고객 = 결제 기간이 걸친 PAID 청구가 있는 Space(정의: paid-customers.ts). 지난달 말(KST) 대비 증감.
  paidCustomers: {
    current: number
    previous: number
    newCount: number
    churnedCount: number
    delta: number
    users: number // 현재 유료 Space 소속 사용자 distinct
  }
  // 최근 7일 PAID 청구 합 — VAT 포함액(BillingCharge.amount 원본).
  newRevenue7dAmount: number
  mrr: {
    actualSupply: number // 공급가
    actualAmount: number // VAT 포함
    potentialSupply: number // 활성 deck 전부 과금 시(면제 포함) 공급가
    potentialAmount: number // VAT 포함
  }
  arr: {
    actualSupply: number
    actualAmount: number
    potentialSupply: number
    potentialAmount: number
  }
}

export async function getAdminMetrics(): Promise<AdminMetrics> {
  const now = new Date()
  const since7d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
  const lastMonthEnd = new Date(kstMonthStart(now).getTime() - 1)

  const [newUsers7d, totalUsers, newRevenue7d, activeMrrAgg, activeDeckCounts, paidCharges, subs] =
    await Promise.all([
      prisma.user.count({ where: { createdAt: { gte: since7d } } }),
      prisma.user.count(),
      prisma.billingCharge.aggregate({
        _sum: { amount: true },
        where: { status: 'PAID', createdAt: { gte: since7d } },
      }),
      // 실제 MRR: 현재 ACTIVE 구독(면제 아님)의 ACTIVE 아이템 공급가 합. CANCEL_AT_PERIOD_END는 제외.
      prisma.subscriptionItem.aggregate({
        _sum: { priceSnapshot: true },
        where: {
          status: 'ACTIVE',
          awaitingTrialEnd: false, // 체험 중 구독 예약은 아직 결제 전
          subscription: { status: 'ACTIVE', exemptFlag: false },
        },
      }),
      // 잠재 MRR: 활성 deck 인스턴스 수 — pricingMode 필터 없음(전 deck FREE_BETA라 상수 0 방지).
      prisma.deckInstance.groupBy({
        by: ['deckAppId'],
        where: { isActive: true },
        _count: { _all: true },
      }),
      // 유료 고객 판정용: 지난달 말·지금을 덮거나 갱신 유예 후보인 PAID 청구만(상·하한)
      prisma.billingCharge.findMany({
        where: {
          status: 'PAID',
          amount: { gt: 0 },
          periodStart: { lte: now },
          periodEnd: { gt: new Date(lastMonthEnd.getTime() - RENEWAL_GRACE_MS) },
        },
        select: { spaceId: true, periodStart: true, periodEnd: true },
      }),
      // 갱신 유예 후보(ACTIVE·PAST_DUE) + 면제(상태 무관) 구독
      prisma.spaceSubscription.findMany({
        where: { OR: [{ status: { in: ['ACTIVE', 'PAST_DUE'] } }, { exemptFlag: true }] },
        select: {
          spaceId: true,
          status: true,
          exemptFlag: true,
          currentPeriodEnd: true,
          items: { where: { status: 'ACTIVE' }, select: { id: true }, take: 1 },
        },
      }),
    ])

  const paid = paidCustomerDelta(
    now,
    // 삭제된 Space 의 보관 결제(spaceId null)는 유료 고객 집계에서 뺀다
    paidCharges.flatMap((c) => (c.spaceId ? [{ ...c, spaceId: c.spaceId }] : [])),
    subs.map(({ items, ...s }) => ({ ...s, hasActiveItem: items.length > 0 }))
  )
  // in: [] 은 0행 정상 반환
  const paidMembers = await prisma.spaceMember.groupBy({
    by: ['userId'],
    where: { spaceId: { in: paid.currentSpaceIds } },
  })

  const activeProducts = await prisma.billingDeckProduct.findMany({
    where: { isActive: true, monthlyPrice: { gt: 0 } },
    select: { id: true, monthlyPrice: true },
  })
  const deckCountById = new Map(activeDeckCounts.map((d) => [d.deckAppId, d._count._all]))
  const potentialMrrSupply = activeProducts.reduce(
    (acc, p) => acc + p.monthlyPrice * (deckCountById.get(p.id) ?? 0),
    0
  )

  const actualMrrSupply = activeMrrAgg._sum.priceSnapshot ?? 0
  const actualMrr = calcAmounts(actualMrrSupply)
  const potentialMrr = calcAmounts(potentialMrrSupply)

  return {
    newUsers7d,
    totalUsers,
    paidCustomers: {
      current: paid.currentSpaceIds.length,
      previous: paid.previousCount,
      newCount: paid.newCount,
      churnedCount: paid.churnedCount,
      delta: paid.delta,
      users: paidMembers.length,
    },
    newRevenue7dAmount: newRevenue7d._sum.amount ?? 0,
    mrr: {
      actualSupply: actualMrr.supplyAmount,
      actualAmount: actualMrr.amount,
      potentialSupply: potentialMrr.supplyAmount,
      potentialAmount: potentialMrr.amount,
    },
    arr: {
      actualSupply: actualMrr.supplyAmount * 12,
      actualAmount: actualMrr.amount * 12,
      potentialSupply: potentialMrr.supplyAmount * 12,
      potentialAmount: potentialMrr.amount * 12,
    },
  }
}
