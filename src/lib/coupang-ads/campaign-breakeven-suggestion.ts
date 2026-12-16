import { prisma } from '@/lib/prisma'
import { NEGATIVE_KEYWORD_RULES, kstDateKey } from '@/lib/coupang-ads/negative-keyword-rules'
import { EXTERNAL_SOURCE_COUPANG_ROCKET_GROWTH } from '@/lib/inv/external-sources'
import { queryProductMargin, type AdAttributionSink } from '@/lib/sh/margin-query'
import { resolveCoupangWorkspaceForSpace } from '@/lib/inv/resolve-coupang-workspace'

/**
 * 캠페인 손익분기 ROAS 제안값 — 브랜드 운영(seller-hub) 데이터로 계산한다.
 * GET /campaigns/[id]/breakeven 에서만 호출한다(후보 조회·리포트 경로에서 호출 금지).
 */

const SUGGEST_DAYS = 90
const MAX_COST_MISSING_SHARE = 0.1

export type SuggestionHoldReason =
  | 'NO_SPACE'
  | 'SELLER_OPS_INACTIVE'
  | 'CHANNEL_AMBIGUOUS'
  | 'LOW_COVERAGE'
  | 'COST_MISSING'
  | 'NO_MARGIN_DATA'
  | 'NON_POSITIVE_MARGIN'
  | 'OUT_OF_RANGE'
  | 'WORKSPACE_MISMATCH'
  | 'NO_AD_SPEND'

export const HOLD_REASON_LABEL: Record<SuggestionHoldReason, string> = {
  NO_SPACE: '작업 공간에 연결되지 않은 워크스페이스입니다',
  SELLER_OPS_INACTIVE: '브랜드 운영을 사용하지 않아 제안할 수 없습니다',
  CHANNEL_AMBIGUOUS: '쿠팡 판매 채널이 없어 제안할 수 없습니다',
  LOW_COVERAGE: '이 캠페인 광고비의 절반 미만만 상품에 연결되어 제안을 보류했습니다',
  COST_MISSING: '원가가 없는 옵션에 광고비가 많이 귀속되어 제안을 보류했습니다',
  NO_MARGIN_DATA: '마진을 계산할 판매 데이터가 없어 제안을 보류했습니다',
  NON_POSITIVE_MARGIN: '광고비 빼기 전 마진이 0 이하라 제안을 보류했습니다',
  OUT_OF_RANGE: '계산된 손익분기 ROAS 가 허용 범위를 벗어나 제안을 보류했습니다',
  WORKSPACE_MISMATCH: '브랜드 운영에 연결된 쿠팡 계정이 이 광고 계정과 달라 제안할 수 없습니다',
  NO_AD_SPEND: '최근 90일 이 캠페인 광고비가 없어 제안할 수 없습니다',
}

export interface BreakevenSuggestion {
  breakevenRoas: number | null
  /** 이 캠페인 광고비 중 상품 옵션에 귀속된 비율(0~1) */
  coverage: number | null
  from: string
  to: string
  holdReason: SuggestionHoldReason | null
  holdMessage: string | null
}

export interface OptionMarginInput {
  revenue: number
  adCost: number
  contributionProfit: number
  costMissing: boolean
}

/**
 * 순수 계산 — 캠페인 하나의 제안값.
 * 옵션별 광고비 전 마진율 (contributionProfit + adCost) / revenue 를 그 캠페인 광고비 귀속액으로 가중 평균한다.
 */
export function computeBreakevenSuggestion(input: {
  campaignAdTotal: number
  byOption: Map<string, number>
  options: Map<string, OptionMarginInput>
}): {
  breakevenRoas: number | null
  coverage: number | null
  holdReason: SuggestionHoldReason | null
} {
  const { campaignAdTotal, byOption, options } = input
  const attributed = [...byOption.values()].reduce((a, v) => a + v, 0)
  const coverage = campaignAdTotal > 0 ? attributed / campaignAdTotal : 0
  const hold = (holdReason: SuggestionHoldReason) => ({ breakevenRoas: null, coverage, holdReason })

  if (campaignAdTotal <= 0) return hold('NO_AD_SPEND')
  if (coverage < NEGATIVE_KEYWORD_RULES.BREAKEVEN_MIN_COVERAGE) return hold('LOW_COVERAGE')

  let missing = 0
  let wSum = 0
  let wRate = 0
  for (const [optionId, w] of byOption) {
    const o = options.get(optionId)
    if (o?.costMissing) missing += w
    if (!o || o.revenue <= 0) continue
    wSum += w
    wRate += w * ((o.contributionProfit + o.adCost) / o.revenue)
  }
  if (attributed > 0 && missing / attributed > MAX_COST_MISSING_SHARE) return hold('COST_MISSING')
  if (wSum <= 0) return hold('NO_MARGIN_DATA')
  const rate = wRate / wSum
  if (rate <= 0) return hold('NON_POSITIVE_MARGIN')
  const roas = Math.round((100 / rate) * 10) / 10
  if (
    roas < NEGATIVE_KEYWORD_RULES.BREAKEVEN_MIN_ROAS ||
    roas > NEGATIVE_KEYWORD_RULES.BREAKEVEN_MAX_ROAS
  ) {
    return hold('OUT_OF_RANGE')
  }
  return { breakevenRoas: roas, coverage, holdReason: null }
}

export async function suggestCampaignBreakeven(
  workspaceId: string,
  campaignId: string,
  now = new Date()
): Promise<BreakevenSuggestion> {
  const to = kstDateKey(new Date(now.getTime() - 24 * 60 * 60 * 1000))
  const from = kstDateKey(new Date(now.getTime() - SUGGEST_DAYS * 24 * 60 * 60 * 1000))
  const out = (
    holdReason: SuggestionHoldReason | null,
    breakevenRoas: number | null = null,
    coverage: number | null = null
  ): BreakevenSuggestion => ({
    breakevenRoas,
    coverage,
    from,
    to,
    holdReason,
    holdMessage: holdReason ? HOLD_REASON_LABEL[holdReason] : null,
  })

  const ws = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { spaceId: true },
  })
  if (!ws?.spaceId) return out('NO_SPACE')
  const spaceId = ws.spaceId

  // 브랜드 운영(seller-hub) 활성 확인
  const deck = await prisma.deckInstance.findUnique({
    where: { spaceId_deckAppId: { spaceId, deckAppId: 'seller-hub' } },
    select: { isActive: true },
  })
  if (!deck?.isActive) return out('SELLER_OPS_INACTIVE')

  // 마진 집계가 읽는 쿠팡 워크스페이스(로켓그로스 위치 연결)가 이 광고 계정과 같아야 한다
  const paired = await resolveCoupangWorkspaceForSpace(spaceId)
  if (!paired || paired.workspaceId !== workspaceId) return out('WORKSPACE_MISMATCH')

  // 쿠팡 광고로 생긴 판매는 판매자배송(「쿠팡」)·로켓그로스 어느 쪽에도 잡히므로 쿠팡 채널을 모두 합쳐 계산한다
  const channels = await prisma.channel.findMany({
    where: { spaceId, isActive: true },
    select: { id: true, name: true, externalSource: true },
  })
  const coupang = channels.filter(
    (c) => c.externalSource === EXTERNAL_SOURCE_COUPANG_ROCKET_GROWTH || c.name.includes('쿠팡')
  )
  if (coupang.length === 0) return out('CHANNEL_AMBIGUOUS')

  const sink: AdAttributionSink = { total: new Map(), byOption: new Map() }
  const margin = await queryProductMargin(
    spaceId,
    { from, to, channels: coupang.map((c) => c.id) },
    { unpaginated: true, adAttribution: sink }
  )
  const options = new Map<string, OptionMarginInput>(
    margin.rows.map((r) => [
      r.optionId,
      {
        revenue: r.revenue,
        adCost: r.adCost,
        contributionProfit: r.contributionProfit,
        costMissing: r.costMissing,
      },
    ])
  )
  const r = computeBreakevenSuggestion({
    campaignAdTotal: sink.total.get(campaignId) ?? 0,
    byOption: sink.byOption.get(campaignId) ?? new Map(),
    options,
  })
  return out(r.holdReason, r.breakevenRoas, r.coverage)
}
