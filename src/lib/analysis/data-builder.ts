// 분석 데이터 빌더 — Prisma에서 데이터를 조회하여 AI 분석 입력 형태로 가공

import { prisma } from '@/lib/prisma'
import {
  calculateCTR,
  calculateCVR,
  calculateROAS,
  hasSignificantSample,
  MIN_SIGNIFICANT_CLICKS,
  MIN_SIGNIFICANT_IMPRESSIONS,
  MIN_SIGNIFICANT_ADCOST,
} from '@/lib/metrics-calculator'
import type {
  AnalysisInput,
  CampaignSummary,
  InefficientKeyword,
  DeterministicSignal,
} from '@/lib/ai/suggestion-types'
import type { AnalysisType } from '@/generated/prisma/client'
import { getNegativeKeywordCandidates } from '@/lib/coupang-ads/negative-keyword-candidates'
import {
  NEGATIVE_KEYWORD_RULES,
  type CampaignNegativeKeywords,
} from '@/lib/coupang-ads/negative-keyword-rules'

// 제거된 키워드 히스토리
export interface RemovedKeyword {
  campaignId: string
  keyword: string
  removedAt: Date
  removedMemo: string | null
}

// 제거된 상품 히스토리
export interface RemovedProduct {
  campaignId: string
  productName: string
  optionId: string
  removedAt: Date
}

// 캠페인 목표 설정
export interface CampaignTargetInfo {
  campaignId: string
  dailyBudget: number | null
  targetRoas: number | null
  effectiveDate: Date
}

// 일별 메모
export interface DailyMemoInfo {
  campaignId: string
  date: Date
  content: string
}

// 캠페인 표시명
export interface CampaignMetaInfo {
  campaignId: string
  displayName: string
}

// 분석 규칙
export interface ActiveRule {
  id: string
  rule: string
  source: string
}

// 확장된 분석 컨텍스트
export interface AnalysisContext extends AnalysisInput {
  removedKeywords: RemovedKeyword[]
  removedProducts: RemovedProduct[]
  campaignTargets: CampaignTargetInfo[]
  recentMemos: DailyMemoInfo[]
  campaignMetas: CampaignMetaInfo[]
  activeRules: ActiveRule[]
  deterministicSignals: DeterministicSignal[]
}

// 목표 ROAS 대비 초과 달성으로 예산 증액을 제안하는 배수 (목표의 N배 이상)
const ROAS_OVERSHOOT_MULT = 1.2
// 목표 ROAS 대비 심각 미달(즉시 중지 검토)로 보는 비율 (목표의 N배 미만)
const ROAS_SEVERE_UNDER_MULT = 0.5
// 목표 ROAS 가 없는 캠페인에 적용하는 손익분기 ROAS(%)
const BREAKEVEN_ROAS = 100

/**
 * 코드가 결정론적으로 판정 후보를 산출한다. 임계는 사용자 데이터(CampaignTarget)에서
 * 오며, 목표가 없는 캠페인은 ROAS 100% 미만일 때만 판정한다.
 * 이 후보가 그대로 제안으로 저장된다(LLM 없음).
 */
function evaluateSignals(
  campaigns: CampaignSummary[],
  campaignTargets: Array<{ campaignId: string; targetRoas: unknown; dailyBudget: unknown }>,
  negativeKeywordCampaigns: CampaignNegativeKeywords[]
): DeterministicSignal[] {
  const signals: DeterministicSignal[] = []

  // 캠페인별 목표 ROAS 맵 (effectiveDate desc 정렬 → 가장 최근의 non-null 값, first-wins).
  // 최신 행이 일예산만 바꾼 행(targetRoas null)이어도 이전 목표를 유지한다.
  const targetMap = new Map<string, { targetRoas: number | null }>()
  for (const t of campaignTargets) {
    if (targetMap.has(t.campaignId)) continue
    const roas = t.targetRoas == null ? null : Number(t.targetRoas)
    if (roas == null || !Number.isFinite(roas)) continue
    targetMap.set(t.campaignId, { targetRoas: roas })
  }

  // 1) 제외 키워드 후보 — 「제외 키워드」 화면과 같은 규칙(getNegativeKeywordCandidates)
  const R = NEGATIVE_KEYWORD_RULES
  for (const c of negativeKeywordCampaigns) {
    for (const k of c.candidates) {
      signals.push({
        type: 'REMOVE_KEYWORD',
        priority: 'HIGH',
        campaignId: c.campaignId,
        campaignName: c.campaignName,
        target: k.keyword,
        metric: 'negative_keyword_candidate',
        currentValue: k.adCost30,
        thresholdValue: null,
        appliedRule: `제외 키워드 후보(${R.WINDOW_DAYS}일 광고비≥${Math.round(c.minAdCost ?? R.MIN_AD_COST).toLocaleString()}원${c.breakevenRoas ? `(손익분기 ROAS ${c.breakevenRoas}% 기준 CPA)` : ''}·클릭≥${R.MIN_CLICKS}·14일 주문 0·${R.PROTECT_DAYS}일 주문 보호)`,
        reason: `${R.WINDOW_DAYS}일 광고비 ${Math.round(k.adCost30).toLocaleString()}원·클릭 ${k.clicks30}회, 14일 주문 0건.`,
      })
    }
  }

  // 2) 캠페인 ROAS 판정 (목표 있으면 목표 대비, 없으면 손익분기 대비)
  for (const c of campaigns) {
    const targetRoas = targetMap.get(c.campaignId)?.targetRoas ?? null
    // ROAS 산출 불가(광고비 0 등) → 결정론 판정 없음
    if (c.roas == null) continue
    const roas = c.roas

    // 목표 미설정: 손익분기(ROAS 100%) 미만만 신호
    if (targetRoas == null) {
      if (roas < BREAKEVEN_ROAS) {
        signals.push({
          type: 'ADJUST_BUDGET',
          priority: 'MEDIUM',
          campaignId: c.campaignId,
          campaignName: c.campaignName,
          target: c.campaignName,
          metric: 'roas',
          currentValue: roas,
          thresholdValue: BREAKEVEN_ROAS,
          appliedRule: '목표 미설정·30일 ROAS 100% 미만(손익분기 이하)',
          reason: `목표 ROAS 미설정, ROAS ${roas}% 로 손익분기(100%) 미만 — 예산 감액 검토.`,
        })
      }
      continue
    }

    if (roas < targetRoas * ROAS_SEVERE_UNDER_MULT) {
      signals.push({
        type: 'PAUSE_CAMPAIGN',
        priority: 'HIGH',
        campaignId: c.campaignId,
        campaignName: c.campaignName,
        target: c.campaignName,
        metric: 'roas',
        currentValue: roas,
        thresholdValue: targetRoas,
        appliedRule: '목표 ROAS',
        reason: `ROAS ${roas}% 로 목표 ${targetRoas}% 의 절반 미만 — 일시 중지 검토.`,
      })
    } else if (roas < targetRoas) {
      signals.push({
        type: 'ADJUST_BUDGET',
        priority: 'MEDIUM',
        campaignId: c.campaignId,
        campaignName: c.campaignName,
        target: c.campaignName,
        metric: 'roas',
        currentValue: roas,
        thresholdValue: targetRoas,
        appliedRule: '목표 ROAS',
        reason: `ROAS ${roas}% 로 목표 ${targetRoas}% 미달 — 예산 감액 검토.`,
      })
    } else if (roas > targetRoas * ROAS_OVERSHOOT_MULT) {
      signals.push({
        type: 'ADJUST_BUDGET',
        priority: 'LOW',
        campaignId: c.campaignId,
        campaignName: c.campaignName,
        target: c.campaignName,
        metric: 'roas',
        currentValue: roas,
        thresholdValue: targetRoas,
        appliedRule: '목표 ROAS',
        reason: `ROAS ${roas}% 로 목표 ${targetRoas}% 초과 달성 — 예산 증액 검토.`,
      })
    }
  }

  return signals
}

/**
 * 워크스페이스의 광고 데이터를 분석 컨텍스트로 빌드
 */
export async function buildAnalysisContext(
  workspaceId: string,
  startDate: Date,
  endDate: Date,
  reportType: AnalysisType = 'DAILY_REVIEW'
): Promise<AnalysisContext> {
  // 캠페인별 집계 — 전환(주문/매출)은 14일 우선(COALESCE), 없으면 1일.
  // 지연 전환을 반영해 ROAS 과소평가를 완화한다. Prisma groupBy는 per-row COALESCE 집계가
  // 불가하여 파라미터화된 raw SQL 사용(기존 데이터/NCA는 orders14d null → 1일로 폴백).
  const campaignGroups = await prisma.$queryRaw<
    Array<{
      campaignId: string
      campaignName: string
      adCost: number | string
      impressions: number | bigint
      clicks: number | bigint
      orders: number | bigint
      revenue: number | string
    }>
  >`
    SELECT "campaignId",
      (ARRAY_AGG("campaignName" ORDER BY "date" DESC, "id" DESC))[1] AS "campaignName",
      SUM("adCost") AS "adCost",
      SUM("impressions") AS "impressions",
      SUM("clicks") AS "clicks",
      SUM(COALESCE("orders14d", "orders1d")) AS "orders",
      SUM(COALESCE("revenue14d", "revenue1d")) AS "revenue"
    FROM "AdRecord"
    WHERE "workspaceId" = ${workspaceId}
      AND "date" >= ${startDate}
      AND "date" <= ${endDate}
    GROUP BY "campaignId"
    ORDER BY SUM("adCost") DESC
  `

  const campaigns: CampaignSummary[] = campaignGroups.map((g) => {
    const totalAdCost = Number(g.adCost ?? 0)
    const totalImpressions = Number(g.impressions ?? 0)
    const totalClicks = Number(g.clicks ?? 0)
    const totalOrders = Number(g.orders ?? 0)
    const totalRevenue = Number(g.revenue ?? 0)

    return {
      campaignId: g.campaignId,
      campaignName: g.campaignName,
      totalAdCost,
      totalImpressions,
      totalClicks,
      totalOrders,
      totalRevenue,
      ctr: calculateCTR(totalClicks, totalImpressions),
      cvr: calculateCVR(totalOrders, totalClicks),
      roas: calculateROAS(totalRevenue, totalAdCost),
    }
  })

  // 비효율 키워드 식별 (광고비 > 0, 전환 = 0) — 전환은 14일 우선(COALESCE).
  // 14일 내 전환된 키워드는 지연 전환으로 보고 비효율에서 제외(1일 기준 오판정 완화).
  const keywordGroups = await prisma.$queryRaw<
    Array<{
      campaignId: string
      campaignName: string
      keyword: string
      adCost: number | string
      impressions: number | bigint
      clicks: number | bigint
      orders: number | bigint
    }>
  >`
    SELECT "campaignId", "keyword",
      (ARRAY_AGG("campaignName" ORDER BY "date" DESC, "id" DESC))[1] AS "campaignName",
      SUM("adCost") AS "adCost",
      SUM("impressions") AS "impressions",
      SUM("clicks") AS "clicks",
      SUM(COALESCE("orders14d", "orders1d")) AS "orders"
    FROM "AdRecord"
    WHERE "workspaceId" = ${workspaceId}
      AND "date" >= ${startDate}
      AND "date" <= ${endDate}
      AND "keyword" IS NOT NULL
    GROUP BY "campaignId", "keyword"
    ORDER BY SUM("adCost") DESC
  `

  // 캠페인별 총 광고비 맵 (costRatio 계산용)
  const campaignAdCostMap = new Map<string, number>()
  for (const c of campaigns) {
    campaignAdCostMap.set(c.campaignId, c.totalAdCost)
  }

  // 표본 미달로 판정 보류된 키워드 수 (관찰용)
  let heldBelowThreshold = 0

  const inefficientKeywords: InefficientKeyword[] = keywordGroups
    .filter((g) => {
      const adCost = Number(g.adCost ?? 0)
      const orders = Number(g.orders ?? 0) // 14일 우선 전환수
      if (!(adCost > 0 && orders === 0)) return false
      // 통계 유의성 가드: 표본(클릭/노출) 또는 지출이 충분한 경우에만 비효율로 판정.
      // 클릭 1~2회 노이즈를 "전환 0 = 비효율"로 오판정하지 않도록 하한 적용.
      const clicks = Number(g.clicks ?? 0)
      const impressions = Number(g.impressions ?? 0)
      if (!hasSignificantSample(clicks, impressions, adCost)) {
        heldBelowThreshold++
        return false
      }
      return true
    })
    .map((g) => {
      const adCost = Number(g.adCost ?? 0)
      const campaignTotal = campaignAdCostMap.get(g.campaignId) ?? 0
      const costRatio =
        campaignTotal > 0
          ? Math.round((adCost / campaignTotal) * 10000) / 100 // 소수점 2자리 %
          : 0
      return {
        campaignId: g.campaignId,
        campaignName: g.campaignName,
        keyword: g.keyword,
        adCost,
        clicks: Number(g.clicks ?? 0),
        impressions: Number(g.impressions ?? 0),
        orders: 0,
        costRatio,
      }
    })

  if (heldBelowThreshold > 0) {
    console.log(
      `[data-builder] 비효율 키워드 ${inefficientKeywords.length}건 (표본 미달 판정 보류 ${heldBelowThreshold}건 제외, ` +
        `클릭<${MIN_SIGNIFICANT_CLICKS} & 노출<${MIN_SIGNIFICANT_IMPRESSIONS} & 광고비<${MIN_SIGNIFICANT_ADCOST}원)`
    )
  }

  // 제거된 키워드 히스토리
  const removedKeywordsRaw = await prisma.keywordStatus.findMany({
    where: { workspaceId, removedAt: { not: null } },
    select: { campaignId: true, keyword: true, removedAt: true, removedMemo: true },
    orderBy: { removedAt: 'desc' },
  })
  const removedKeywords: RemovedKeyword[] = removedKeywordsRaw.map((k) => ({
    campaignId: k.campaignId,
    keyword: k.keyword,
    removedAt: k.removedAt!,
    removedMemo: k.removedMemo,
  }))

  // 제거된 상품 히스토리
  const removedProductsRaw = await prisma.productStatus.findMany({
    where: { workspaceId, removedAt: { not: null } },
    select: { campaignId: true, productName: true, optionId: true, removedAt: true },
    orderBy: { removedAt: 'desc' },
  })
  const removedProducts: RemovedProduct[] = removedProductsRaw.map((p) => ({
    campaignId: p.campaignId,
    productName: p.productName,
    optionId: p.optionId,
    removedAt: p.removedAt!,
  }))

  // 캠페인별 목표 설정 (최신 effectiveDate 기준)
  const campaignTargets = await prisma.campaignTarget.findMany({
    where: { workspaceId },
    select: { campaignId: true, dailyBudget: true, targetRoas: true, effectiveDate: true },
    orderBy: { effectiveDate: 'desc' },
  })

  // 최근 메모 (최근 30일)
  const thirtyDaysAgo = new Date()
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30)
  const recentMemos = await prisma.dailyMemo.findMany({
    where: { workspaceId, date: { gte: thirtyDaysAgo } },
    select: { campaignId: true, date: true, content: true },
    orderBy: { date: 'desc' },
    take: 50,
  })

  // 캠페인 표시명
  const campaignMetas = await prisma.campaignMeta.findMany({
    where: { workspaceId },
    select: { campaignId: true, displayName: true },
  })

  // 활성 분석 규칙
  const activeRulesRaw = await prisma.analysisRule.findMany({
    where: { workspaceId, isActive: true },
    select: { id: true, rule: true, source: true },
    orderBy: { createdAt: 'asc' },
  })

  // 제외 키워드 후보 — 실패해도 분석은 계속(해당 신호만 생략)
  let negativeKeywordCampaigns: CampaignNegativeKeywords[] = []
  try {
    negativeKeywordCampaigns = (await getNegativeKeywordCandidates(workspaceId)).campaigns
  } catch (err) {
    console.error('[data-builder] 제외 키워드 후보 조회 실패 — REMOVE_KEYWORD 신호 생략', err)
  }

  return {
    reportType,
    periodStart: startDate.toISOString().split('T')[0],
    periodEnd: endDate.toISOString().split('T')[0],
    campaigns,
    inefficientKeywords,
    removedKeywords,
    removedProducts,
    campaignTargets,
    recentMemos,
    campaignMetas,
    activeRules: activeRulesRaw,
    deterministicSignals: evaluateSignals(campaigns, campaignTargets, negativeKeywordCampaigns),
  }
}
