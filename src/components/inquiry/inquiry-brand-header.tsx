import { cn } from '@/lib/utils'

/** 대화창·폼 공통 머리글 — 로고(있으면) + 제목(브랜드명, 없으면 폼 이름). 브랜드가 있으면 폼 이름을 아래에 작게. */
export function InquiryBrandHeader({
  brand,
  formName,
  as: Heading = 'h1',
  className,
  children,
}: {
  brand: { name: string; logoUrl: string | null } | null
  formName: string
  as?: 'h1' | 'h2'
  className?: string
  children?: React.ReactNode
}) {
  return (
    <header className={cn('flex items-center gap-3', className)}>
      {brand?.logoUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={brand.logoUrl} alt="" className="size-8 rounded object-contain" />
      )}
      <div className="min-w-0 flex-1">
        <Heading className="truncate text-base font-semibold">{brand?.name ?? formName}</Heading>
        {brand && <p className="truncate text-xs text-muted-foreground">{formName}</p>}
      </div>
      {children}
    </header>
  )
}
