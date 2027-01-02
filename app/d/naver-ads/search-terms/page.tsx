import { redirect } from 'next/navigation'
import { EmptyState } from '@/components/naver-ads/empty-state'
import { NaverAdsFilters } from '@/components/naver-ads/filters'
import { Pager } from '@/components/naver-ads/pager'
import { SearchTermTable } from '@/components/naver-ads/search-term-table'
import { StatusLine, UnsyncedNotice, showScheduleLine } from '@/components/naver-ads/status-line'
import { resolveDeckContext } from '@/lib/api-helpers'
import { NAVER_ADS_DECK_ID } from '@/lib/deck-routes'
import { count } from '@/lib/naver-ads/format'
import { loadSearchTerms } from '@/lib/naver-ads/view-data'
import {
  parseSearchTermParams,
  quickPeriods,
  searchTermsHref,
  yesterdayKst,
  type RawQuery,
} from '@/lib/naver-ads/view-params'

type Props = { searchParams: Promise<RawQuery> }

export default async function NaverAdsSearchTermsPage({ searchParams }: Props) {
  const ctx = await resolveDeckContext(NAVER_ADS_DECK_ID)
  if ('error' in ctx) redirect('/my-deck')
  const now = new Date()
  const params = parseSearchTermParams(await searchParams, now)
  const { view, status, connection, lastActive, brands, campaigns, adgroups } =
    await loadSearchTerms(ctx.space.id, params, now)

  const showSchedule = showScheduleLine({ empty: view.empty, status, connection })

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold tracking-tight">검색어 성과</h1>
      <StatusLine status={status} connection={connection} showSchedule={showSchedule} />
      <UnsyncedNotice campaigns={view.unsyncedCampaigns} />
      <NaverAdsFilters
        screen="search-terms"
        params={params}
        brands={brands}
        campaigns={campaigns}
        adgroups={adgroups}
        quick={quickPeriods(now)}
        yesterday={yesterdayKst(now)}
      />
      <SearchTermTable view={view} params={params} />
      {view.empty ? (
        <EmptyState
          screen="searchTerms"
          reason={view.empty}
          status={status}
          connection={connection}
          period={params.period}
          clearHref={searchTermsHref({ period: params.period })}
          dataStart={view.dataStart}
          lastActive={
            lastActive && {
              period: lastActive,
              href: searchTermsHref({ ...params, period: lastActive, page: 1 }),
            }
          }
        />
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Pager
            page={view.page}
            pageCount={view.pageCount}
            hrefFor={(page) => searchTermsHref({ ...params, page })}
          />
          <span className="text-sm text-muted-foreground tabular-nums">
            {`검색어 ${count(view.total)}개`}
          </span>
        </div>
      )}
    </div>
  )
}
