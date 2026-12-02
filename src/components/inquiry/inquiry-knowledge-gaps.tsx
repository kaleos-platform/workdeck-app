'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { getInquiryConversationPath } from '@/lib/deck-routes'
import { formatInquiryDateTime } from './inquiry-status'
import type { Brand, KnowledgeGap } from './inquiry-knowledge'

const PAGE_SIZE = 50

export function InquiryKnowledgeGaps({
  brands,
  version,
  onAnswer,
  onChanged,
}: {
  brands: Brand[]
  version: number
  onAnswer: (gap: KnowledgeGap) => void
  onChanged: () => void
}) {
  const [gaps, setGaps] = useState<KnowledgeGap[] | null>(null)
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [error, setError] = useState(false)
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [labels, setLabels] = useState<Record<string, string>>({})

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/d/inquiry/knowledge/gaps?page=${page}`)
      if (!res.ok) throw new Error()
      const d = (await res.json()) as { gaps: KnowledgeGap[]; total: number }
      setGaps(d.gaps)
      setTotal(d.total)
      setError(false)
    } catch {
      setError(true)
    }
  }, [page])
  useEffect(() => {
    void load()
  }, [load, version])

  // 분류 이름 — 없어도 목록은 쓸 수 있다
  useEffect(() => {
    fetch('/api/d/inquiry/settings')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { categories?: { key: string; label: string }[] } | null) => {
        if (d?.categories) setLabels(Object.fromEntries(d.categories.map((c) => [c.key, c.label])))
      })
      .catch(() => {})
  }, [])

  async function setHandled(id: string, handled: boolean) {
    try {
      const res = await fetch(`/api/d/inquiry/knowledge/gaps/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handled }),
      })
      if (!res.ok) throw new Error()
      return true
    } catch {
      toast.error('처리하지 못했습니다. 잠시 후 다시 시도해 주세요.')
      return false
    }
  }

  async function ignore(gap: KnowledgeGap) {
    if (pendingId) return
    setPendingId(gap.conversationId)
    const ok = await setHandled(gap.conversationId, true)
    setPendingId(null)
    if (!ok) return
    // 뒤쪽 페이지의 마지막 행이면 앞 페이지로, 아니면 목록·전체 건수를 다시 읽는다
    if (page > 1 && gaps?.length === 1) setPage(page - 1)
    else void load()
    onChanged()
    toast('목록에서 뺐습니다', {
      duration: 5000,
      action: {
        label: '되돌리기',
        onClick: async () => {
          if (await setHandled(gap.conversationId, false)) {
            void load()
            onChanged()
          }
        },
      },
    })
  }

  if (error) {
    return (
      <p className="text-sm text-muted-foreground">
        목록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.
      </p>
    )
  }
  if (!gaps) return <p className="text-sm text-muted-foreground">불러오는 중…</p>

  const brandName = (id: string | null) =>
    id === null ? '공통' : (brands.find((b) => b.id === id)?.name ?? '-')

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        FAQ로 답하지 못해 접수된 질문과, AI 초안이 「확인 필요」를 남긴 문의입니다. 문의 원문이 보관
        기간이 지나 지워지면 이 목록에서도 사라집니다.
      </p>
      {gaps.length === 0 ? (
        <p className="rounded-md border py-10 text-center text-sm text-muted-foreground">
          AI가 답하지 못한 질문이 없습니다
        </p>
      ) : (
        <ul className="divide-y rounded-md border">
          {gaps.map((g) => (
            <li key={g.conversationId} className="space-y-2 px-3 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={g.reason === 'FAQ_UNANSWERED' ? 'default' : 'secondary'}>
                  {g.reason === 'FAQ_UNANSWERED'
                    ? 'FAQ 답 없음'
                    : `확인 필요 ${g.missingInfo.length}건`}
                </Badge>
                <span className="text-xs text-muted-foreground">
                  {g.category ? (labels[g.category] ?? g.category) : '미분류'} ·{' '}
                  {brandName(g.brandId)} · {formatInquiryDateTime(g.createdAt)}
                </span>
              </div>
              <p className="text-sm">{g.summary ?? '요약 없음'}</p>
              {g.missingInfo.length > 0 && (
                <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
                  {g.missingInfo.map((m, i) => (
                    <li key={i}>{m}</li>
                  ))}
                </ul>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" onClick={() => onAnswer(g)}>
                  답변 추가
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pendingId !== null}
                  onClick={() => void ignore(g)}
                >
                  무시
                </Button>
                <Link
                  href={getInquiryConversationPath(g.conversationId)}
                  className="text-sm underline underline-offset-2"
                >
                  문의 보기
                </Link>
              </div>
            </li>
          ))}
        </ul>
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
