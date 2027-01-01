import type { ReactNode } from 'react'
import { count, pct, won } from '@/lib/naver-ads/format'
import type { OverviewView } from '@/lib/naver-ads/overview-core'
import { AmountSplit } from './amount-split'
import { ConvHelp } from './conv-help'

function Item({
  label,
  className = 'text-lg font-semibold',
  children,
}: {
  label: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={`tabular-nums ${className}`}>{children}</dd>
    </div>
  )
}

export function KpiRow({
  totals,
  unknownDays,
  partialDays = 0,
  beforeDays = 0,
}: {
  totals: OverviewView['totals']
  unknownDays: number
  partialDays?: number // unknownDays 중 일부 계정만 빠진 날
  beforeDays?: number
}) {
  const cpc = totals?.cpc ?? null
  return (
    <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
      <dl className="flex flex-wrap gap-x-8 gap-y-3">
        <Item label="광고비">{won(totals?.cost ?? null)}</Item>
        <Item label="구매(건)">{count(totals?.purchaseCount ?? null)}</Item>
        <Item
          label={
            <>
              구매 금액 <ConvHelp />
            </>
          }
        >
          <AmountSplit
            amount={totals?.purchaseAmount ?? null}
            direct={totals?.purchaseDirect ?? null}
            indirect={totals?.purchaseIndirect ?? null}
          />
        </Item>
        <Item label="구매 ROAS" className="text-2xl font-bold">
          {pct(totals?.purchaseRoas ?? null)}
        </Item>
        <Item label="CPC">{won(cpc === null ? null : Math.round(cpc))}</Item>
        <Item label="전체 전환 ROAS(장바구니 등 포함)" className="text-lg text-muted-foreground">
          {pct(totals?.allRoas ?? null)}
        </Item>
      </dl>
      {unknownDays > 0 && (
        <p className="text-xs text-amber-700 dark:text-amber-400">
          {`⚠ 수집 안 된 ${unknownDays}일 제외`}
          {partialDays > 0 && `(그중 ${partialDays}일은 일부 계정만)`}
        </p>
      )}
      {beforeDays > 0 && (
        <p className="text-xs text-muted-foreground">{`보관 시작 전 ${beforeDays}일`}</p>
      )}
    </div>
  )
}
