'use client'

import { useState, useEffect } from 'react'
import Link from 'next/link'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { ArrowUp, ArrowDown, Minus } from 'lucide-react'
import { getDaysAgoStrKst } from '@/lib/date-range'
import { getDeltaColor } from '@/lib/delta-color'
import { getCoupangAdsCampaignPath } from '@/lib/deck-routes'

type CampaignMetrics = {
  totalAdCost: number
  totalRevenue: number
  avgRoas: number | null
}

type CampaignSummary = {
  budgetUtilization: number | null
  roasAchievement: number | null
}

export type CampaignWithMetrics = {
  id: string
  name: string
  displayName: string
  adTypes: string[]
  metrics: CampaignMetrics
  prevMetrics: CampaignMetrics | null
  currentTarget: { dailyBudget: number | null; targetRoas: number | null } | null
  minDate: string | null
  maxDate: string | null
  summary?: CampaignSummary
}

function calcDiff(current: number, prev: number): number | null {
  if (prev === 0) return null
  return Math.round(((current - prev) / prev) * 1000) / 10
}

function getBudgetStatus(value: number | null) {
  if (value === null) return null
  if (value >= 80 && value <= 120)
    return { label: '정상', textColor: 'text-green-600', bgColor: 'bg-green-50' }
  if (value > 120) return { label: '초과', textColor: 'text-red-600', bgColor: 'bg-red-50' }
  return { label: '부족', textColor: 'text-amber-600', bgColor: 'bg-amber-50' }
}

function getRoasStatus(value: number | null) {
  if (value === null) return null
  if (value >= 90) return { label: '좋음', textColor: 'text-green-600', bgColor: 'bg-green-50' }
  if (value >= 60) return { label: '보통', textColor: 'text-amber-600', bgColor: 'bg-amber-50' }
  return { label: '손해 위험', textColor: 'text-red-600', bgColor: 'bg-red-50' }
}

const metricLayout =
  'text-right max-sm:flex max-sm:flex-wrap max-sm:items-center max-sm:justify-end max-sm:gap-x-2 max-sm:whitespace-nowrap max-sm:[&>p:first-child]:mr-auto'

function DiffBadge({ diff }: { diff: number | null }) {
  if (diff === null) return null
  return (
    <div className={`flex items-center justify-end gap-0.5 text-xs ${getDeltaColor(diff)}`}>
      {diff > 0 ? (
        <ArrowUp className="h-3 w-3" />
      ) : diff < 0 ? (
        <ArrowDown className="h-3 w-3" />
      ) : (
        <Minus className="h-3 w-3" />
      )}
      <span>
        {diff > 0 ? `+${diff}` : diff === 0 ? '변동 없음' : `${diff}`}
        {diff !== 0 && '%'}
      </span>
    </div>
  )
}

export function CampaignListWithMetrics({
  from,
  to,
  initialCampaigns,
}: {
  from: string
  to: string
  initialCampaigns?: CampaignWithMetrics[]
}) {
  const [campaigns, setCampaigns] = useState<CampaignWithMetrics[]>(initialCampaigns ?? [])
  const [loadedPeriod, setLoadedPeriod] = useState(initialCampaigns ? `${from}:${to}` : '')
  const [isLoading, setIsLoading] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      setIsLoading(true)
      try {
        const res = await fetch(`/api/campaigns?startDate=${from}&endDate=${to}`, {
          signal: controller.signal,
        })
        if (!res.ok) return
        const data = (await res.json()) as CampaignWithMetrics[]
        if (!controller.signal.aborted) {
          setCampaigns(data)
          setLoadedPeriod(`${from}:${to}`)
        }
      } catch {
        // 취소되거나 실패한 조회가 다른 기간의 최신 결과를 덮지 않도록 한다.
      } finally {
        if (!controller.signal.aborted) setIsLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [from, to, initialCampaigns])

  // 서버 초기 결과는 재검증 중에도 표시하되 다른 기간의 수치는 숨긴다.
  const showLoading = isLoading && loadedPeriod !== `${from}:${to}`

  // 해당 기간에 데이터가 있는 캠페인만 표시 (광고비 또는 매출 > 0)
  const activeCampaigns = (loadedPeriod === `${from}:${to}` ? campaigns : []).filter(
    (c) => c.metrics.totalAdCost > 0 || c.metrics.totalRevenue > 0
  )

  // adType 기준 그룹핑
  const groups = new Map<string, CampaignWithMetrics[]>()
  for (const c of activeCampaigns) {
    const key = c.adTypes[0] ?? '기타'
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(c)
  }

  const yesterday = getDaysAgoStrKst(1)

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">캠페인별 성과</CardTitle>
      </CardHeader>
      <CardContent>
        {showLoading ? (
          <p className="py-6 text-center text-sm text-muted-foreground">불러오는 중...</p>
        ) : activeCampaigns.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            해당 기간에 데이터가 없습니다
          </p>
        ) : (
          <div className="space-y-1">
            {Array.from(groups.entries()).map(([adType, groupCampaigns], groupIdx) => (
              <div key={adType} className={groupIdx > 0 ? 'mt-4 border-t pt-4' : ''}>
                {/* 광고 유형 그룹 헤더 */}
                <p className="mb-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  {adType}
                </p>

                <div className="space-y-1.5">
                  {groupCampaigns.map((campaign) => {
                    const { metrics, prevMetrics, currentTarget, summary } = campaign
                    const adCostDiff = prevMetrics
                      ? calcDiff(metrics.totalAdCost, prevMetrics.totalAdCost)
                      : null
                    const roasDiff =
                      metrics.avgRoas !== null && prevMetrics?.avgRoas != null
                        ? calcDiff(metrics.avgRoas, prevMetrics.avgRoas)
                        : null
                    const revenueDiff = prevMetrics
                      ? calcDiff(metrics.totalRevenue, prevMetrics.totalRevenue)
                      : null

                    const budgetStatus = getBudgetStatus(summary?.budgetUtilization ?? null)
                    const roasStatus = getRoasStatus(summary?.roasAchievement ?? null)

                    return (
                      <Link
                        key={campaign.id}
                        href={`${getCoupangAdsCampaignPath(campaign.id)}?from=${from}&to=${to}`}
                        className="grid grid-cols-1 items-center gap-3 rounded-md border px-4 py-2.5 transition-colors hover:bg-muted/50 sm:grid-cols-[1fr_auto_auto] sm:gap-6"
                      >
                        {/* Col 1: 캠페인명 + 기간/상태 */}
                        <div className="min-w-0">
                          <p className="text-sm font-medium max-sm:wrap-anywhere sm:truncate">
                            {campaign.displayName}
                          </p>
                          {campaign.maxDate && (
                            <div className="flex items-center gap-1.5 text-xs text-muted-foreground max-sm:flex-wrap">
                              <span>
                                {campaign.minDate} ~ {campaign.maxDate}
                              </span>
                              {campaign.maxDate < yesterday && (
                                <span className="font-medium text-orange-500">· 업로드 필요</span>
                              )}
                            </div>
                          )}
                        </div>

                        {/* Col 2: 일예산/소진율 + 목표ROAS/달성율 쌍 */}
                        <div className="flex gap-4 text-xs max-sm:flex-wrap max-sm:whitespace-nowrap max-sm:tabular-nums">
                          {/* 일예산 + 소진율 */}
                          <div className="flex flex-col gap-0.5">
                            <div className="flex items-center gap-1">
                              <span className="text-muted-foreground">일 예산</span>
                              <span className="font-medium">
                                {currentTarget?.dailyBudget != null
                                  ? `${currentTarget.dailyBudget.toLocaleString('ko-KR')}원`
                                  : '-'}
                              </span>
                            </div>
                            {budgetStatus && summary?.budgetUtilization != null ? (
                              <span className={budgetStatus.textColor}>
                                소진율 {summary.budgetUtilization.toFixed(1)}%
                              </span>
                            ) : (
                              <span className="text-muted-foreground">소진율 -</span>
                            )}
                          </div>
                          {/* 목표ROAS + 달성율 */}
                          <div className="flex flex-col gap-0.5">
                            <div className="flex items-center gap-1">
                              <span className="text-muted-foreground">목표 ROAS</span>
                              <span className="font-medium">
                                {currentTarget?.targetRoas != null
                                  ? `${currentTarget.targetRoas}%`
                                  : '-'}
                              </span>
                            </div>
                            {roasStatus && summary?.roasAchievement != null ? (
                              <span className={roasStatus.textColor}>
                                달성율 {summary.roasAchievement.toFixed(1)}%
                              </span>
                            ) : (
                              <span className="text-muted-foreground">달성율 -</span>
                            )}
                          </div>
                        </div>

                        {/* Col 3: 모바일에서는 지표마다 한 행을 쓰고 긴 값과 증감은 다음 줄로 보낸다. */}
                        <div className="flex items-start gap-5 max-sm:flex-col max-sm:items-stretch max-sm:gap-2 max-sm:tabular-nums">
                          <div className={`${metricLayout} sm:min-w-[72px]`}>
                            <p className="text-xs text-muted-foreground">총 광고비</p>
                            <p className="text-sm font-medium">
                              {metrics.totalAdCost.toLocaleString('ko-KR')}원
                            </p>
                            <DiffBadge diff={adCostDiff} />
                          </div>
                          <div className={`${metricLayout} sm:min-w-[64px]`}>
                            <p className="text-xs text-muted-foreground">평균 ROAS</p>
                            <p className="text-sm font-medium">
                              {metrics.avgRoas !== null ? `${metrics.avgRoas.toFixed(2)}%` : '-'}
                            </p>
                            <DiffBadge diff={roasDiff} />
                          </div>
                          <div className={`${metricLayout} sm:min-w-[80px]`}>
                            <p className="text-xs text-muted-foreground">총 매출액</p>
                            <p className="text-sm font-medium">
                              {metrics.totalRevenue.toLocaleString('ko-KR')}원
                            </p>
                            <DiffBadge diff={revenueDiff} />
                          </div>
                        </div>
                      </Link>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
