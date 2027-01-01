import { count, won } from '@/lib/naver-ads/format'

export function AmountSplit({
  amount,
  direct,
  indirect,
}: {
  amount: number | null
  direct: number | null
  indirect: number | null
}) {
  return (
    <div className="tabular-nums">
      <div>{won(amount)}</div>
      {amount !== null && (
        <div className="text-xs text-muted-foreground">
          {`직접 ${count(direct)} · 간접 ${count(indirect)}`}
        </div>
      )}
    </div>
  )
}
