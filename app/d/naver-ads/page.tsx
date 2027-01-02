import { redirect } from 'next/navigation'
import { CampaignTable } from '@/components/naver-ads/campaign-table'
import { DailyChart } from '@/components/naver-ads/daily-chart'
import { EmptyState } from '@/components/naver-ads/empty-state'
import { NaverAdsFilters } from '@/components/naver-ads/filters'
import { KpiRow } from '@/components/naver-ads/kpi-row'
import { StatusLine, UnsyncedNotice, showScheduleLine } from '@/components/naver-ads/status-line'
import { resolveDeckContext } from '@/lib/api-helpers'
import { NAVER_ADS_DECK_ID } from '@/lib/deck-routes'
import { loadOverview } from '@/lib/naver-ads/view-data'
import {
  overviewHref,
  parseViewParams,
  quickPeriods,
  yesterdayKst,
  type RawQuery,
} from '@/lib/naver-ads/view-params'

type Props = { searchParams: Promise<RawQuery> }

export default async function NaverAdsPage({ searchParams }: Props) {
  const ctx = await resolveDeckContext(NAVER_ADS_DECK_ID)
  if ('error' in ctx) redirect('/my-deck')
  const now = new Date()
  const params = parseViewParams(await searchParams, now)
  const { view, status, connection, lastActive } = await loadOverview(ctx.space.id, params, now)

  const { empty, daily } = view
  const showSchedule = showScheduleLine({ empty: empty, status, connection })
  const emptyState = empty && (
    <EmptyState
      screen="overview"
      reason={empty}
      status={status}
      connection={connection}
      period={params.period}
      clearHref={overviewHref({ period: params.period })}
      dataStart={view.dataStart}
      lastActive={
        lastActive && {
          period: lastActive,
          href: overviewHref({ ...params, period: lastActive }),
        }
      }
    />
  )

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold tracking-tight">개요</h1>
      <StatusLine status={status} connection={connection} showSchedule={showSchedule} />
      <UnsyncedNotice campaigns={view.unsyncedCampaigns} />
      <NaverAdsFilters
        screen="overview"
        params={params}
        brands={view.brands}
        quick={quickPeriods(now)}
        yesterday={yesterdayKst(now)}
      />
      {empty && empty !== 'NO_SPEND' ? (
        emptyState
      ) : (
        <>
          <KpiRow
            totals={view.totals}
            unknownDays={view.unknownDates.length}
            partialDays={daily.filter((d) => d.partial && !d.before).length}
            beforeDays={daily.filter((d) => d.before).length}
          />
          <DailyChart daily={daily} />
          {view.zeroDates.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {`노출 수 미집계 ${view.zeroDates.length}일(광고비·구매 0은 확인됨)`}
            </p>
          )}
          {emptyState || (
            <CampaignTable key={overviewHref(params)} campaigns={view.campaigns} params={params} />
          )}
        </>
      )}
    </div>
  )
}
