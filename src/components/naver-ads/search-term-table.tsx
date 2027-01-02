import { ArrowDown, ArrowUp } from 'lucide-react'
import Link from 'next/link'

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { count, mdLabel, pct, rate, won } from '@/lib/naver-ads/format'
import { RETENTION_DAYS } from '@/lib/naver-ads/plan'
import type { SearchTermsView } from '@/lib/naver-ads/search-terms-core'
import { searchTermsHref, type SearchTermParams, type SortKey } from '@/lib/naver-ads/view-params'
import { AmountSplit } from './amount-split'
import { ConvHelp } from './conv-help'
import { PartialMark } from './partial-mark'

const NUM = 'text-right tabular-nums'
const STICKY = 'sticky left-0 z-10 bg-background'

// 컬럼 폭 합계 1180px (검색어 열 220 + 아래 합 960). 두 ROAS 열은 정렬 화살표 몫 포함
const COLUMNS: { key: SortKey; label: string; width: string; muted?: boolean }[] = [
  { key: 'impressions', label: '노출', width: 'w-[90px]' },
  { key: 'clicks', label: '클릭', width: 'w-[80px]' },
  { key: 'ctr', label: '클릭률', width: 'w-[90px]' },
  { key: 'cost', label: '광고비', width: 'w-[110px]' },
  { key: 'purchaseCount', label: '구매', width: 'w-[70px]' },
  { key: 'cvr', label: '전환율', width: 'w-[90px]' },
  { key: 'purchaseAmount', label: '구매 금액', width: 'w-[180px]' },
  { key: 'purchaseRoas', label: '구매 ROAS', width: 'w-[110px]' },
  { key: 'allRoas', label: '전체 전환 ROAS', width: 'w-[140px]', muted: true },
]

function BasisNotice({ basis }: { basis: SearchTermsView['basis'] }) {
  const { completeDays, totalDays, beforeDates, unknownDates, zeroDays, starts } = basis
  const same = starts.every((s) => s.start === starts[0].start)
  const since = same
    ? starts[0] && `${mdLabel(starts[0].start)}부터`
    : starts.map((s) => `${s.name ?? `계정 ${s.customerId}`}: ${mdLabel(s.start)}부터`).join(' · ')

  return (
    <>
      {(unknownDates.length > 0 || beforeDates.length > 0) && (
        <p className="text-xs text-muted-foreground">
          {`${totalDays}일 중 ${completeDays}일이 모든 계정에서 수집됨`}
          {beforeDates.length > 0 &&
            since &&
            ` · 검색어별 구매는 ${since} 볼 수 있습니다(네이버 보관 ${RETENTION_DAYS.SHOPPINGKEYWORD_CONVERSION_DETAIL}일)`}
          {beforeDates.length > 0 && ` · 보관 시작 전 ${beforeDates.length}일`}
          {unknownDates.length > 0 && (
            <span className="text-amber-700 dark:text-amber-400">
              {` · 수집 안 된 ${unknownDates.length}일 제외`}
            </span>
          )}
        </p>
      )}
      {zeroDays > 0 && (
        <p className="text-xs text-muted-foreground">
          {`노출 수 미집계 ${zeroDays}일(광고비·구매 0은 확인됨)`}
        </p>
      )}
    </>
  )
}

/** 기준 안내 줄 + 표. 행이 없으면 안내만 남기고 빈 상태는 page 가 그린다 */
export function SearchTermTable({
  view,
  params,
}: {
  view: SearchTermsView
  params: SearchTermParams
}) {
  return (
    <>
      {/* 보관 시작 전 빈 화면은 EmptyState 가 같은 안내를 한다 */}
      {view.empty !== 'BEFORE_START' && <BasisNotice basis={view.basis} />}
      {!view.empty && (
        <Table className="min-w-[1180px] table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead className={`${STICKY} w-[220px]`}>검색어</TableHead>
              {COLUMNS.map(({ key, label, width, muted }) => {
                const current = params.sort === key
                const dir = current && params.dir === 'desc' ? 'asc' : 'desc'
                const Arrow = params.dir === 'asc' ? ArrowUp : ArrowDown
                return (
                  <TableHead
                    key={key}
                    aria-sort={
                      current ? (params.dir === 'asc' ? 'ascending' : 'descending') : undefined
                    }
                    className={`${width} text-right ${muted ? 'text-muted-foreground' : ''}`}
                  >
                    <Link
                      href={searchTermsHref({ ...params, sort: key, dir, page: 1 })}
                      className="relative z-[1] inline-flex min-h-11 items-center gap-1 rounded-md align-middle hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {label}
                      {current && <Arrow aria-hidden className="size-3" />}
                    </Link>
                    {key === 'purchaseAmount' && <ConvHelp />}
                  </TableHead>
                )
              })}
            </TableRow>
          </TableHeader>
          <TableBody>
            {view.rows.map((row) => (
              <TableRow key={row.searchTerm} className="group hover:bg-muted">
                <TableCell className={`${STICKY} group-hover:bg-muted`}>
                  <div className="flex min-w-0 items-center gap-1">
                    <span title={row.searchTerm} className="min-w-0 truncate">
                      {row.searchTerm}
                    </span>
                    {row.partial && <PartialMark days={row.unknownDays} />}
                  </div>
                  <div
                    title={row.adgroupName ?? undefined}
                    className="truncate text-xs text-muted-foreground"
                  >
                    {row.adgroupName ?? `광고그룹 ${row.adgroupCount}개`}
                  </div>
                </TableCell>
                <TableCell className={NUM}>{count(row.impressions)}</TableCell>
                <TableCell className={NUM}>{count(row.clicks)}</TableCell>
                <TableCell className={NUM}>{rate(row.ctr)}</TableCell>
                <TableCell className={NUM}>{won(row.cost)}</TableCell>
                <TableCell className={NUM}>{count(row.purchaseCount)}</TableCell>
                <TableCell className={NUM}>{rate(row.cvr)}</TableCell>
                <TableCell className="text-right">
                  <AmountSplit
                    amount={row.purchaseAmount}
                    direct={row.purchaseDirect}
                    indirect={row.purchaseIndirect}
                  />
                </TableCell>
                <TableCell className={NUM}>{pct(row.purchaseRoas)}</TableCell>
                <TableCell className={`${NUM} text-muted-foreground`}>{pct(row.allRoas)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  )
}
