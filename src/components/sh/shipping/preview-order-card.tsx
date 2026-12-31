import { ChevronDown } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'

type PreviewOrderCardProps = {
  index: number
  recipient?: string
  phone?: string
  address?: string
  product?: string
  quantity?: string
  details: [string, string][]
  detailLabel?: string
}

// 각 미리보기의 원본 순서를 그대로 보여 준다. 추가·저장용 주문은 생성하지 않는다.
export function PreviewOrderCard({
  index,
  recipient,
  phone,
  address,
  product,
  quantity,
  details,
  detailLabel = '상세 보기',
}: PreviewOrderCardProps) {
  return (
    <article
      aria-label={`미리보기 ${index + 1}행`}
      className="min-w-0 rounded-lg border bg-background px-3 pt-3 text-sm [overflow-wrap:anywhere]"
    >
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-xs text-muted-foreground tabular-nums">#{index + 1}</span>
        <strong className="min-w-0 font-semibold">{recipient || '받는분 없음'}</strong>
        <span className="text-xs text-muted-foreground tabular-nums">{phone || '전화 없음'}</span>
      </div>
      <p className="mt-1 text-muted-foreground">{address || '주소 없음'}</p>
      <p className="mt-2 whitespace-pre-wrap">
        {product || '상품명 없음'}
        {quantity && <span className="font-medium"> × {quantity}</span>}
      </p>
      <Collapsible className="mt-2 border-t">
        <CollapsibleTrigger className="flex min-h-11 w-full items-center justify-between gap-2 text-xs font-medium text-muted-foreground [&[data-state=open]>svg]:rotate-180">
          {detailLabel}
          <ChevronDown className="size-4" aria-hidden />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-x-2 gap-y-2 pb-3 text-xs">
            {details.map(([label, value], i) => (
              <div className="contents" key={i}>
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="whitespace-pre-wrap">{value || '—'}</dd>
              </div>
            ))}
          </dl>
        </CollapsibleContent>
      </Collapsible>
    </article>
  )
}
