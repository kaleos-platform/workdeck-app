import { redirect } from 'next/navigation'
import { EmptyState } from '@/components/naver-ads/empty-state'
import { NaverAdsFilters } from '@/components/naver-ads/filters'
import { Pager } from '@/components/naver-ads/pager'
import { SearchTermTable } from '@/components/naver-ads/search-term-table'
import { StatusLine, UnsyncedNotice, canCollect } from '@/components/naver-ads/status-line'
import { resolveDeckContext } from '@/lib/api-helpers'
import { NAVER_ADS_DECK_ID } from '@/lib/deck-routes'
import { count } from '@/lib/naver-ads/format'
import { loadSearchTerms } from '@/lib/naver-ads/view-data'
import { parseSearchTermParams, searchTermsHref, type RawQuery } from '@/lib/naver-ads/view-params'

type Props = { searchParams: Promise<RawQuery> }

export default async function NaverAdsSearchTermsPage({ searchParams }: Props) {
  const ctx = await resolveDeckContext(NAVER_ADS_DECK_ID)
  if ('error' in ctx) redirect('/my-deck')
  const params = parseSearchTermParams(await searchParams)
  const { view, status, connection, brands, campaigns, adgroups } = await loadSearchTerms(
    ctx.space.id,
    params,
    new Date()
  )

  // 빈 상태가 있으면 일정 문구는 빈 상태가 맡는다(중복 방지)
  const showSchedule =
    !view.empty &&
    canCollect(connection) &&
    (status.lastCollectedDate === null || status.backfill !== null)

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
      />
      <SearchTermTable view={view} params={params} />
      {view.empty ? (
        <EmptyState
          screen="searchTerms"
          reason={view.empty}
          status={status}
          connection={connection}
          clearHref={searchTermsHref({ days: params.days })}
          widerHref={
            params.days === 90 ? undefined : searchTermsHref({ ...params, days: 90, page: 1 })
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
