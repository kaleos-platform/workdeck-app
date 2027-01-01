'use client'

import Link from 'next/link'
import { ArrowRight, ChevronRight, ShieldCheck } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { DECK_LABELS } from '@/components/approvals/types'
import { getDeckMeta } from '@/lib/deck-meta'
import { APPROVALS_PATH } from '@/lib/deck-routes'
import { useApprovalIndicator } from './approval-indicator-provider'

function elapsed(iso: string) {
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / 60000)
  if (minutes < 1) return '방금'
  if (minutes < 60) return minutes + '분 전'
  if (minutes < 1440) return Math.floor(minutes / 60) + '시간 전'
  return Math.floor(minutes / 1440) + '일 전'
}

function reviewHref(id: string, path: string | null) {
  if (path === null) return APPROVALS_PATH + '?actionId=' + encodeURIComponent(id)
  // 전용 검토 링크는 문의 대화의 단일 경로만 허용한다.
  return /^\/d\/inquiry\/c\/[\w-]+$/.test(path) ? path : APPROVALS_PATH
}

export function ApprovalIndicator() {
  const { data, status, refresh } = useApprovalIndicator()
  if (status === 'hidden') return null
  const label = data
    ? '대기 ' + data.total + '건'
    : status === 'error'
      ? '조회 실패'
      : '불러오는 중'
  return (
    <Popover
      onOpenChange={(open) => {
        if (open) refresh()
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative size-11 data-[state=open]:bg-accent sm:size-9"
          aria-label={'AI 요청 승인, ' + label}
        >
          <ShieldCheck className="size-5" />
          {data && data.total > 0 && (
            <Badge
              aria-hidden="true"
              className="pointer-events-none absolute top-0 -right-1 h-4 min-w-4 px-1 text-[10px] tabular-nums ring-1 ring-background"
            >
              {data.total > 99 ? '99+' : data.total}
            </Badge>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        aria-label="AI 요청 승인"
        align="end"
        collisionPadding={12}
        className="flex max-h-[var(--radix-popover-content-available-height)] w-[min(23rem,calc(100vw-24px))] flex-col gap-0 overflow-hidden rounded-xl p-0"
      >
        <div className="flex shrink-0 items-center justify-between border-b px-4 py-3">
          <h2 className="text-sm font-semibold">AI 요청 승인</h2>
          {data && <Badge variant="secondary">전체 대기 {data.total}건</Badge>}
        </div>
        <div aria-busy={status === 'loading'} className="min-h-0 divide-y overflow-y-auto px-2">
          {status === 'loading' && (
            <p role="status" className="p-4 text-sm text-muted-foreground">
              승인 요청을 불러오는 중
            </p>
          )}
          {status === 'error' && (
            <div className="p-3 text-center">
              <p role="alert" className="text-sm text-destructive">
                승인 요청을 불러오지 못했습니다
              </p>
              <Button variant="outline" className="mt-2 h-11" onClick={refresh}>
                다시 시도
              </Button>
            </div>
          )}
          {data?.total === 0 && (
            <p className="p-4 text-center text-sm text-muted-foreground">
              대기 중인 승인 요청이 없습니다
            </p>
          )}
          {data?.items.map((item) => {
            const meta = getDeckMeta(item.deckKey)
            const Icon = meta?.icon ?? ShieldCheck
            const name =
              meta?.name ??
              (Object.hasOwn(DECK_LABELS, item.deckKey) ? DECK_LABELS[item.deckKey] : '기타 업무')
            return (
              <Link
                key={item.id}
                prefetch={false}
                href={reviewHref(item.id, item.reviewOnlyPath)}
                className="flex min-h-11 items-center gap-3 px-2 py-3 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted">
                  <Icon className="size-4" />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="text-xs text-muted-foreground">
                    {name} · <time dateTime={item.createdAt}>{elapsed(item.createdAt)}</time>
                  </span>
                  <span className="text-sm font-medium break-words">{item.safeSummary}</span>
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </Link>
            )
          })}
        </div>
        <Link
          prefetch={false}
          href={APPROVALS_PATH}
          className="flex min-h-12 shrink-0 items-center justify-center gap-2 border-t text-sm font-medium hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          전체 보기 <ArrowRight className="size-4" />
        </Link>
      </PopoverContent>
    </Popover>
  )
}
