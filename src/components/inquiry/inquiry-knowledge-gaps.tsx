'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { ChevronRight } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { formatInquiryDateTime } from './inquiry-status'
import { brandLabel } from './inquiry-knowledge-fields'
import { InquiryKnowledgeGapPanel, patchGap } from './inquiry-knowledge-gap-panel'
import type { Brand, KnowledgeGap, KnowledgeItem } from './inquiry-knowledge'

const PAGE_SIZE = 50

const rowId = (id: string) => `gap-row-${id}`

export function InquiryKnowledgeGaps({
  brands,
  items,
  onChanged,
}: {
  brands: Brand[]
  items: KnowledgeItem[]
  /** 항목·건수를 다시 읽는다. 실패하면 null */
  onChanged: () => Promise<KnowledgeItem[] | null>
}) {
  const [gaps, setGaps] = useState<KnowledgeGap[] | null>(null)
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [error, setError] = useState(false)
  const [labels, setLabels] = useState<Record<string, string>>({})
  // 패널은 누른 때의 gap 을 들고 있다 — 처리돼 목록에서 빠져도 열려 있어야 한다
  const [selected, setSelected] = useState<KnowledgeGap | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/d/inquiry/knowledge/gaps?page=${page}`)
      if (!res.ok) throw new Error()
      const d = (await res.json()) as { gaps: KnowledgeGap[]; total: number }
      setGaps(d.gaps)
      setTotal(d.total)
      setError(false)
      // 뒤쪽 페이지가 비었으면(패널에서 바로 해결) 앞 페이지로
      if (!d.gaps.length && page > 1) setPage(page - 1)
      return d.gaps
    } catch {
      setError(true)
      return null
    }
  }, [page])
  useEffect(() => {
    void load()
  }, [load])

  // 분류 이름 — 없어도 목록은 쓸 수 있다
  useEffect(() => {
    fetch('/api/d/inquiry/settings')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { categories?: { key: string; label: string }[] } | null) => {
        if (d?.categories) setLabels(Object.fromEntries(d.categories.map((c) => [c.key, c.label])))
      })
      .catch(() => {})
  }, [])

  // 해결·무시 뒤 — 패널을 닫고 목록에서 빼고 되돌리기를 준다
  function done(id: string, message: string) {
    setSelected(null)
    setGaps((cur) => cur?.filter((g) => g.conversationId !== id) ?? null)
    void load()
    void onChanged()
    toast(message, {
      duration: 5000,
      action: {
        label: '되돌리기',
        onClick: async () => {
          if ((await patchGap(id, { handled: false })).ok) {
            void load()
            void onChanged()
          }
        },
      },
    })
  }

  // 패널을 연 사이 다른 곳에서 처리됐다 — 되돌리기 없이 닫고 새로 읽는다
  function gone(id: string) {
    setSelected(null)
    setGaps((cur) => cur?.filter((g) => g.conversationId !== id) ?? null)
    void load()
    void onChanged()
    toast('이미 처리된 질문이에요')
  }

  if (error && !gaps) {
    return (
      <p className="text-sm text-muted-foreground">
        목록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.
      </p>
    )
  }
  if (!gaps) return <p className="text-sm text-muted-foreground">불러오는 중…</p>

  const category = (g: KnowledgeGap) => (g.category ? (labels[g.category] ?? g.category) : '미분류')

  return (
    <div ref={wrapRef} tabIndex={-1} className="space-y-3 outline-none">
      <p className="text-sm text-muted-foreground">
        FAQ로 답하지 못해 접수된 질문과, AI 초안이 「확인 필요」를 남긴 문의입니다. 줄을 누르면
        오른쪽에서 처리합니다. 문의 원문이 보관 기간이 지나 지워지면 이 목록에서도 사라집니다.
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          목록을 새로 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.
        </p>
      )}
      {gaps.length === 0 ? (
        <p className="rounded-md border py-10 text-center text-sm text-muted-foreground">
          AI가 답하지 못한 질문이 없습니다
        </p>
      ) : (
        <ul className="divide-y rounded-md border">
          {gaps.map((g) => {
            const faq = g.reason === 'FAQ_UNANSWERED'
            const active = selected?.conversationId === g.conversationId
            return (
              <li key={g.conversationId}>
                <button
                  type="button"
                  id={rowId(g.conversationId)}
                  aria-haspopup="dialog"
                  aria-current={active ? 'true' : undefined}
                  onClick={() => setSelected(g)}
                  className={cn(
                    'flex min-h-12 w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset sm:min-h-11',
                    active && 'bg-muted'
                  )}
                >
                  <Badge variant={faq ? 'default' : 'secondary'} className="shrink-0">
                    {faq ? 'FAQ 답 없음' : `확인 필요 ${g.missingInfo.length}건`}
                  </Badge>
                  <span className="min-w-0 flex-1 truncate">{g.summary ?? '요약 없음'}</span>
                  <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">
                    {category(g)} · {brandLabel(brands, g.brandId)}
                  </span>
                  <span className="hidden shrink-0 text-xs text-muted-foreground tabular-nums sm:inline">
                    {formatInquiryDateTime(g.createdAt)}
                  </span>
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {selected && (
        <InquiryKnowledgeGapPanel
          key={selected.conversationId}
          gap={selected}
          categoryLabel={category(selected)}
          items={items}
          brands={brands}
          onClose={() => setSelected(null)}
          onDone={(message) => done(selected.conversationId, message)}
          onReloadItems={onChanged}
          onReloadGaps={async () => {
            const next = await load()
            const fresh = next?.find((g) => g.conversationId === selected.conversationId)
            if (fresh) setSelected(fresh)
            return fresh ?? null
          }}
          onGapAt={(gapAt) => setSelected((cur) => cur && { ...cur, gapAt })}
          onGone={() => gone(selected.conversationId)}
          restoreFocus={() =>
            (document.getElementById(rowId(selected.conversationId)) ?? wrapRef.current)?.focus()
          }
        />
      )}
      {total > PAGE_SIZE && (
        <div className="flex items-center justify-end gap-2 text-sm">
          <Button
            variant="outline"
            size="sm"
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >
            이전
          </Button>
          <span className="tabular-nums">
            {page} / {Math.ceil(total / PAGE_SIZE)}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={page >= Math.ceil(total / PAGE_SIZE)}
            onClick={() => setPage(page + 1)}
          >
            다음
          </Button>
        </div>
      )}
    </div>
  )
}
