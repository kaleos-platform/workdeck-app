'use client'

import { ChevronDown, ChevronRight } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, type MouseEvent, type ReactNode } from 'react'

import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { count, pct, rate, won } from '@/lib/naver-ads/format'
import type { AdgroupRow, CampaignRow } from '@/lib/naver-ads/overview-core'
import { searchTermsHref, type ViewParams } from '@/lib/naver-ads/view-params'
import { AmountSplit } from './amount-split'
import { ConvHelp } from './conv-help'
import { PartialMark } from './partial-mark'

const NUM = 'text-right tabular-nums'
const STICKY = 'sticky left-0 z-10 bg-background'

function Row({
  row,
  href,
  lead,
  children,
}: {
  row: CampaignRow | AdgroupRow
  href: string
  lead?: ReactNode
  children?: ReactNode
}) {
  const router = useRouter()
  // 링크·버튼 클릭은 그쪽에서 처리한다
  const open = (e: MouseEvent) => {
    if (!(e.target as HTMLElement).closest('a, button')) router.push(href)
  }
  return (
    <TableRow onClick={open} className="group cursor-pointer hover:bg-muted">
      <TableCell className={`${STICKY} group-hover:bg-muted`}>
        <div className={`flex min-w-0 items-center gap-1 ${lead ? '' : 'pl-9'}`}>
          {lead}
          <Link href={href} title={row.name} className="min-w-0 truncate hover:underline">
            {row.name}
          </Link>
          {children}
          {row.partial && <PartialMark days={row.unknownDays} />}
        </div>
      </TableCell>
      <TableCell className={NUM}>{count(row.impressions)}</TableCell>
      <TableCell className={NUM}>{count(row.clicks)}</TableCell>
      <TableCell className={NUM}>{rate(row.ctr)}</TableCell>
      <TableCell className={NUM}>{won(row.cost)}</TableCell>
      <TableCell className={NUM}>{won(row.cpc === null ? null : Math.round(row.cpc))}</TableCell>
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
  )
}

export function CampaignTable({
  campaigns,
  params,
}: {
  campaigns: CampaignRow[]
  params: ViewParams
}) {
  const [expanded, setExpanded] = useState(
    () => new Set(campaigns.filter((c) => c.cost > 0).map((c) => c.id))
  )
  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })

  return (
    // 컬럼 폭 합계 1050px
    <Table className="min-w-[1220px] table-fixed">
      <TableHeader>
        <TableRow>
          <TableHead className={`${STICKY} w-[240px]`}>캠페인/광고그룹</TableHead>
          <TableHead className="w-[90px] text-right">노출</TableHead>
          <TableHead className="w-[80px] text-right">클릭</TableHead>
          <TableHead className="w-[85px] text-right">클릭률</TableHead>
          <TableHead className="w-[110px] text-right">광고비</TableHead>
          <TableHead className="w-[80px] text-right">CPC</TableHead>
          <TableHead className="w-[70px] text-right">구매</TableHead>
          <TableHead className="w-[85px] text-right">전환율</TableHead>
          <TableHead className="h-11 w-[180px] text-right">
            구매 금액 <ConvHelp />
          </TableHead>
          <TableHead className="w-[90px] text-right">구매 ROAS</TableHead>
          <TableHead className="w-[110px] text-right text-muted-foreground">
            전체 전환 ROAS
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {campaigns.map((campaign) => {
          const open = expanded.has(campaign.id)
          const Chevron = open ? ChevronDown : ChevronRight
          const base = { period: params.period, brand: params.brand, campaign: campaign.id }
          return [
            <Row
              key={campaign.id}
              row={campaign}
              href={searchTermsHref(base)}
              lead={
                <button
                  type="button"
                  aria-expanded={open}
                  aria-label="광고그룹 펼치기"
                  onClick={() => toggle(campaign.id)}
                  className="relative inline-flex size-8 shrink-0 items-center justify-center rounded-md after:absolute after:-inset-y-1.5 after:-right-1 after:-left-2 after:content-[''] focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Chevron className="size-4" />
                </button>
              }
            />,
            ...(open ? campaign.adgroups : []).map((adgroup) => (
              <Row
                key={`${campaign.id}|${adgroup.id}`}
                row={adgroup}
                href={searchTermsHref({ ...base, adgroup: adgroup.id })}
              >
                {adgroup.brandLabel && (
                  <Badge variant="secondary" className="max-w-20 shrink-0">
                    <span className="truncate">{adgroup.brandLabel}</span>
                  </Badge>
                )}
              </Row>
            )),
          ]
        })}
      </TableBody>
    </Table>
  )
}
