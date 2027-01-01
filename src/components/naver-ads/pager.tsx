import Link from 'next/link'

import { Button } from '@/components/ui/button'

function Step({ label, href }: { label: string; href: string | null }) {
  if (!href) {
    return (
      <span
        aria-disabled="true"
        className="inline-flex h-11 items-center px-3 text-sm text-muted-foreground opacity-50 sm:h-9"
      >
        {label}
      </span>
    )
  }
  return (
    <Button asChild variant="outline" className="h-11 sm:h-9">
      <Link href={href} aria-label={`${label} 페이지`}>
        {label}
      </Link>
    </Button>
  )
}

export function Pager({
  page,
  pageCount,
  hrefFor,
}: {
  page: number
  pageCount: number
  hrefFor: (page: number) => string
}) {
  if (pageCount <= 1) return null
  return (
    <nav aria-label="페이지" className="flex items-center gap-2">
      <Step label="이전" href={page > 1 ? hrefFor(page - 1) : null} />
      <span className="text-sm tabular-nums">{`${page} / ${pageCount}`}</span>
      <Step label="다음" href={page < pageCount ? hrefFor(page + 1) : null} />
    </nav>
  )
}
