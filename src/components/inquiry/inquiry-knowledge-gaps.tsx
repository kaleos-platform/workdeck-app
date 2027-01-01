'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { getInquiryConversationPath } from '@/lib/deck-routes'
import { isSettingsBlocked, isUnfixable } from '@/lib/inquiry/knowledge-test-copy'
import { cn } from '@/lib/utils'
import { ChevronDown, Loader2 } from 'lucide-react'
import { formatInquiryDateTime } from './inquiry-status'
import type { Brand, KnowledgeGap, KnowledgeItem } from './inquiry-knowledge'
import {
  requestTest,
  TestOutcomeView,
  TOUCH,
  type TestOutcome,
} from './inquiry-knowledge-test-panel'

const PAGE_SIZE = 50

type RowTest = { running: boolean; outcome?: TestOutcome; itemId?: string }

export function InquiryKnowledgeGaps({
  brands,
  items,
  version,
  onAnswer,
  onReinforce,
  onChanged,
}: {
  brands: Brand[]
  items: KnowledgeItem[]
  version: number
  onAnswer: (gap: KnowledgeGap) => void
  onReinforce: (gap: KnowledgeGap, itemId: string | undefined, onSaved: () => void) => void
  onChanged: () => void
}) {
  const [gaps, setGaps] = useState<KnowledgeGap[] | null>(null)
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [error, setError] = useState(false)
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [labels, setLabels] = useState<Record<string, string>>({})
  const [tests, setTests] = useState<Record<string, RowTest>>({})
  // 한 번에 한 행만 펼친다
  const [openId, setOpenId] = useState<string | null>(null)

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

  const setTest = (id: string, test?: RowTest) =>
    setTests((prev) => {
      const next = { ...prev }
      if (test) next[id] = test
      else delete next[id]
      return next
    })

  async function test(id: string) {
    setTest(id, { running: true })
    const outcome = await requestTest(`/api/d/inquiry/knowledge/gaps/${id}/test`)
    setTest(id, { running: false, outcome })
    // 결과가 왔는데 접혀 있으면 펼친다 — 다른 행을 보고 있으면 건드리지 않는다
    setOpenId((cur) => cur ?? id)
  }

  /** 성공하면 200, 실패하면 토스트 후 상태 코드 */
  async function patch(id: string, body: Record<string, unknown>) {
    let status = 0
    try {
      const res = await fetch(`/api/d/inquiry/knowledge/gaps/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (res.ok) return 200
      status = res.status
      const message = ((await res.json().catch(() => null)) as { message?: string } | null)?.message
      if (message) {
        toast.error(message)
        return status
      }
    } catch {}
    toast.error('처리하지 못했어요. 잠시 후 다시 시도해 주세요.')
    return status
  }

  // 해결·무시 공통 — 목록에서 빼고 되돌리기를 준다
  async function close(gap: KnowledgeGap, body: Record<string, unknown>, message: string) {
    if (pendingId) return
    const id = gap.conversationId
    setPendingId(id)
    const status = await patch(id, body)
    setPendingId(null)
    if (status === 409) void test(id)
    if (status !== 200) return
    setTest(id)
    setOpenId((cur) => (cur === id ? null : cur))
    // 뒤쪽 페이지의 마지막 행이면 앞 페이지로, 아니면 목록·전체 건수를 다시 읽는다
    if (page > 1 && gaps?.length === 1) setPage(page - 1)
    else void load()
    onChanged()
    toast(message, {
      duration: 5000,
      action: {
        label: '되돌리기',
        onClick: async () => {
          if ((await patch(id, { handled: false })) === 200) {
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
          {gaps.map((g) => {
            const row = tests[g.conversationId]
            const outcome = row?.outcome
            const faq = g.reason === 'FAQ_UNANSWERED'
            const candidates = outcome?.kind === 'answer' ? (outcome.resolveItemIds ?? []) : []
            const itemId = row?.itemId ?? candidates[0]
            const unfixable = outcome?.kind === 'handoff' && isUnfixable(outcome.detail)
            const noItem = outcome?.kind === 'answer' && candidates.length === 0
            const title = (id: string) => items.find((i) => i.id === id)?.question ?? '항목'
            const open = openId === g.conversationId
            const panelId = `gap-panel-${g.conversationId}`
            return (
              <li key={g.conversationId}>
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={panelId}
                  onClick={() => setOpenId(open ? null : g.conversationId)}
                  className={cn(
                    'flex min-h-11 w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset sm:min-h-9',
                    open && 'bg-muted/40'
                  )}
                >
                  <Badge variant={faq ? 'default' : 'secondary'} className="shrink-0">
                    {faq ? 'FAQ 답 없음' : `확인 필요 ${g.missingInfo.length}건`}
                  </Badge>
                  <span className={cn('min-w-0 flex-1', open ? 'whitespace-normal' : 'truncate')}>
                    {g.summary ?? '요약 없음'}
                  </span>
                  <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">
                    {g.category ? (labels[g.category] ?? g.category) : '미분류'} ·{' '}
                    {brandName(g.brandId)}
                  </span>
                  <span className="hidden shrink-0 text-xs text-muted-foreground tabular-nums sm:inline">
                    {formatInquiryDateTime(g.createdAt)}
                  </span>
                  <ChevronDown
                    aria-hidden
                    className={cn(
                      'size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
                      open && 'rotate-180'
                    )}
                  />
                </button>
                <div id={panelId} hidden={!open} className="space-y-2 px-3 pt-1 pb-3">
                  <p className="text-xs text-muted-foreground sm:hidden">
                    {g.category ? (labels[g.category] ?? g.category) : '미분류'} ·{' '}
                    {brandName(g.brandId)} · {formatInquiryDateTime(g.createdAt)}
                  </p>
                  {g.missingInfo.length > 0 && (
                    <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
                      {g.missingInfo.map((m, i) => (
                        <li key={i}>{m}</li>
                      ))}
                    </ul>
                  )}
                  <div aria-live="polite">
                    {outcome && (
                      <div className="space-y-2 rounded-md bg-muted/40 p-3 text-sm">
                        <TestOutcomeView
                          outcome={outcome}
                          passTitle="지금 지식으로 답할 수 있어요"
                          handoffTitle="아직 담당자에게 넘어가요"
                        />
                        {noItem && <p>통과했지만 근거 항목을 고를 수 없어요</p>}
                        {candidates.length > 1 && (
                          <Select
                            value={itemId}
                            onValueChange={(v) => setTest(g.conversationId, { ...row!, itemId: v })}
                          >
                            <SelectTrigger
                              className={cn('w-full bg-background sm:w-64', TOUCH)}
                              aria-label="근거 항목"
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {candidates.map((id) => (
                                <SelectItem key={id} value={id}>
                                  {title(id)}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        )}
                        {outcome.kind === 'answer' && itemId && (
                          <Button
                            size="sm"
                            className={TOUCH}
                            disabled={pendingId !== null}
                            onClick={() =>
                              void close(
                                g,
                                {
                                  handled: true,
                                  itemId,
                                  gapAt: outcome.gapAt,
                                  snapshotHash: outcome.snapshotHash,
                                },
                                '해결됨으로 처리했어요'
                              )
                            }
                          >
                            해결됨으로 처리
                          </Button>
                        )}
                        {outcome.kind === 'handoff' &&
                          !unfixable &&
                          !isSettingsBlocked(outcome.detail) && (
                            <Button
                              size="sm"
                              className={TOUCH}
                              onClick={() =>
                                onReinforce(
                                  g,
                                  outcome.candidateItemIds[0],
                                  () => void test(g.conversationId)
                                )
                              }
                            >
                              항목 보강
                            </Button>
                          )}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {faq && (
                      <Button
                        size="sm"
                        className={TOUCH}
                        variant={outcome?.kind === 'answer' ? 'outline' : 'default'}
                        disabled={!g.summary || row?.running}
                        aria-busy={row?.running}
                        onClick={() => void test(g.conversationId)}
                      >
                        {row?.running && <Loader2 className="animate-spin" aria-hidden />}
                        지금 지식으로 테스트
                      </Button>
                    )}
                    {!unfixable && !noItem && (
                      <Button
                        size="sm"
                        className={TOUCH}
                        variant={faq ? 'outline' : 'default'}
                        onClick={() => onAnswer(g)}
                      >
                        답변 추가
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      className={TOUCH}
                      disabled={pendingId !== null}
                      onClick={() => void close(g, { handled: true }, '목록에서 뺐어요')}
                    >
                      무시
                    </Button>
                    <Link
                      href={getInquiryConversationPath(g.conversationId)}
                      className="inline-flex min-h-11 items-center text-sm underline underline-offset-2 sm:min-h-8"
                    >
                      문의 보기
                    </Link>
                  </div>
                  {faq && !g.summary && (
                    <p className="text-xs text-muted-foreground">요약이 없어 테스트할 수 없어요</p>
                  )}
                </div>
              </li>
            )
          })}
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
