/**
 * 광고 지표 합산 (순수 함수). 구매 = convType 'purchase', 직접 = convMethod 1, 간접 = 2.
 */
export type Metrics = {
  impressions: number
  clicks: number
  cost: number
  purchaseCount: number
  purchaseAmount: number // convType purchase, 직접+간접(+그 밖 convMethod)
  purchaseDirect: number
  purchaseIndirect: number // convMethod 1 / 2 금액
  allConvAmount: number // 모든 convType 금액
}
export type Ratios = {
  purchaseRoas: number | null
  allRoas: number | null
  cpc: number | null
  ctr: number | null // 클릭률 = 클릭 ÷ 노출
  cvr: number | null // 구매 전환율 = 구매 ÷ 클릭
}
export type PerfInput = { impressions: number; clicks: number; cost: number }
export type ConvInput = {
  convMethod: number
  convType: string
  convCount: number
  convAmount: number
}

export function emptyMetrics(): Metrics {
  return {
    impressions: 0,
    clicks: 0,
    cost: 0,
    purchaseCount: 0,
    purchaseAmount: 0,
    purchaseDirect: 0,
    purchaseIndirect: 0,
    allConvAmount: 0,
  }
}

export function addPerf(m: Metrics, r: PerfInput): void {
  m.impressions += r.impressions
  m.clicks += r.clicks
  m.cost += r.cost
}

export function addConv(m: Metrics, r: ConvInput): void {
  m.allConvAmount += r.convAmount
  if (r.convType !== 'purchase') return
  m.purchaseCount += r.convCount
  m.purchaseAmount += r.convAmount
  if (r.convMethod === 1) m.purchaseDirect += r.convAmount
  if (r.convMethod === 2) m.purchaseIndirect += r.convAmount
}

/** ROAS 는 % (금액 ÷ 광고비 × 100). 분모 0 이면 null */
export function ratios(m: Metrics): Ratios {
  return {
    purchaseRoas: m.cost > 0 ? (m.purchaseAmount / m.cost) * 100 : null,
    allRoas: m.cost > 0 ? (m.allConvAmount / m.cost) * 100 : null,
    cpc: m.clicks > 0 ? m.cost / m.clicks : null,
    ctr: m.impressions > 0 ? (m.clicks / m.impressions) * 100 : null,
    cvr: m.clicks > 0 ? (m.purchaseCount / m.clicks) * 100 : null,
  }
}
