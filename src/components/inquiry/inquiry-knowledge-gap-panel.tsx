'use client'

import { useRef, useState } from 'react'
import Link from 'next/link'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { getInquiryConversationPath } from '@/lib/deck-routes'
import { rankSimilarItems } from '@/lib/inquiry/knowledge-similar'
import { hasTemplatePlaceholder } from '@/lib/inquiry/knowledge-text'
import { cn } from '@/lib/utils'
import {
  brandLabel,
  canSaveForm,
  COMMON,
  formBody,
  formFromItem,
  KnowledgeFields,
  MAX_A,
  saveErrorMessage,
  type KnowledgeForm,
  type SaveErrorBody,
} from './inquiry-knowledge-fields'
import {
  requestTest,
  TestOutcomeView,
  TOUCH,
  type TestOutcome,
} from './inquiry-knowledge-test-panel'
import { formatInquiryDateTime } from './inquiry-status'
import type { Brand, KnowledgeGap, KnowledgeItem } from './inquiry-knowledge'

export async function patchGap(
  id: string,
  body: Record<string, unknown>
): Promise<{
  ok: boolean
  status: number
  code?: string
  message?: string
  gapAt?: string | null
}> {
  let status = 0
  try {
    const res = await fetch(`/api/d/inquiry/knowledge/gaps/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (res.ok) return { ok: true, status: res.status }
    status = res.status
    const data = (await res.json().catch(() => null)) as {
      message?: string
      code?: string
      gapAt?: string | null
    } | null
    if (data?.message) {
      // GAP_STALE 은 호출부가 남은 gap 에 따라 안내한다
      if (data.code !== 'GAP_STALE') toast.error(data.message)
      return { ok: false, status, ...data }
    }
  } catch {}
  toast.error('처리하지 못했어요. 잠시 후 다시 시도해 주세요.')
  return { ok: false, status }
}

/** kind gap = 저장된 지식으로 판정(해결 근거가 된다), draft = 저장 전 내용 미리보기 */
type Test = { key: string; kind: 'gap' | 'draft'; outcome: TestOutcome }

type Suggest = { loading?: boolean; topic?: string | null; message?: string }

const testKey = (gap: KnowledgeGap, targetId: string | null, form: KnowledgeForm) =>
  JSON.stringify([gap.conversationId, gap.gapAt, targetId, formBody(form)])

const newForm = (gap: KnowledgeGap): KnowledgeForm => ({
  visibility: gap.reason === 'MISSING_INFO' ? 'INTERNAL' : 'PUBLIC',
  brandId: gap.brandId ?? COMMON,
  // 고객 유래 글(요약·확인 필요)은 입력칸에 채우지 않는다
  question: '',
  answer: '',
})

export function InquiryKnowledgeGapPanel({
  gap,
  categoryLabel,
  items,
  brands,
  onClose,
  onDone,
  onReloadItems,
  onReloadGaps,
  onGapAt,
  onGone,
  restoreFocus,
}: {
  gap: KnowledgeGap
  categoryLabel: string
  items: KnowledgeItem[]
  brands: Brand[]
  onClose: () => void
  /** 해결·무시 성공 */
  onDone: (message: string) => void
  onReloadItems: () => Promise<KnowledgeItem[] | null>
  onReloadGaps: () => Promise<KnowledgeGap | null>
  /** GAP_STALE — 서버가 알려 준 지금 gap 시각 */
  onGapAt: (gapAt: string) => void
  /** GAP_STALE — 그 사이 처리돼 남은 gap 이 없다 */
  onGone: () => void
  restoreFocus: () => void
}) {
  // 비슷한 항목은 열 때 한 번 고른다 — 새로 고침이 편집 중인 칸을 바꾸면 안 된다
  // FAQ 답 없음은 공개 FAQ로만 해결된다 — 내부 지식 항목으로 열면 테스트·해결이 막힌다
  const [similar] = useState(() =>
    rankSimilarItems(
      gap.summary ?? '',
      gap.reason === 'FAQ_UNANSWERED' ? items.filter((i) => i.visibility === 'PUBLIC') : items,
      gap.brandId
    )
  )
  const [targetId, setTargetId] = useState<string | null>(similar[0]?.id ?? null)
  const [baseline, setBaseline] = useState(() =>
    similar[0] ? formFromItem(similar[0]) : newForm(gap)
  )
  const [form, setForm] = useState(baseline)
  const [contacts, setContacts] = useState<string[] | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [resolved, setResolved] = useState(false)
  const [test, setTest] = useState<Test | null>(null)
  const [testing, setTesting] = useState(false)
  const [chosenId, setChosenId] = useState<string | null>(null)
  const [suggest, setSuggest] = useState<Suggest | null>(null)
  // 'close'·'ignore' 또는 바꿀 대상 — 저장하지 않은 변경이 있을 때 확인
  const [discard, setDiscard] = useState<'close' | 'ignore' | { id: string | null } | null>(null)
  const seq = useRef(0)
  // 네트워크 오류로 결과를 모르는 새 항목 저장의 보낸 값
  const unconfirmed = useRef<ReturnType<typeof formBody> | null>(null)
  const resultRef = useRef<HTMLDivElement>(null)

  const faq = gap.reason === 'FAQ_UNANSWERED'
  const gapTestable = faq && !!gap.summary
  const dirty = (Object.keys(form) as (keyof KnowledgeForm)[]).some((k) => form[k] !== baseline[k])
  const busy = saving || pending
  const key = testKey(gap, targetId, form)
  // 응답이 왔을 때 비교할 지금 키
  const keyRef = useRef(key)
  keyRef.current = key

  const target = items.find((i) => i.id === targetId)
  const title = (id: string) => items.find((i) => i.id === id)?.question ?? '항목'

  // 카드: 테스트 근거 항목 → 글자 비교 순. 지금 고치는 항목은 항상 보인다
  const evidence =
    test?.outcome.kind === 'answer'
      ? (test.outcome.resolveItemIds ?? [])
      : test?.outcome.kind === 'handoff'
        ? test.outcome.candidateItemIds
        : []
  const ranked = [...new Set([...evidence, ...similar.map((i) => i.id)])]
    .filter((id) => items.some((i) => i.id === id))
    .slice(0, 3)
  const cardIds = target && !ranked.includes(target.id) ? [...ranked, target.id] : ranked
  const cards = cardIds.map((id) => items.find((i) => i.id === id)!)

  const blocked =
    form.visibility === 'INTERNAL'
      ? '내부 지식은 고객 대화창이 쓰지 않아 테스트하지 않아요'
      : !gap.summary
        ? '요약이 없어 테스트할 수 없어요'
        : hasTemplatePlaceholder(form.answer)
          ? '틀의 <…> 자리를 채운 뒤 테스트해 주세요'
          : null
  const useGapTest = !dirty && gapTestable
  const canTest =
    !blocked &&
    !busy &&
    !testing &&
    (useGapTest ||
      (form.question.trim() !== '' && form.answer.trim() !== '' && form.answer.length <= MAX_A))

  async function runTest(
    kind: Test['kind'],
    forGap: KnowledgeGap,
    forId: string | null,
    values: KnowledgeForm
  ) {
    const n = ++seq.current
    const sentKey = testKey(forGap, forId, values)
    // 저장 직후 호출은 아직 다시 그리기 전일 수 있다
    keyRef.current = sentKey
    setTesting(true)
    const outcome =
      kind === 'gap'
        ? await requestTest(`/api/d/inquiry/knowledge/gaps/${forGap.conversationId}/test`)
        : await requestTest('/api/d/inquiry/knowledge/test', {
            draft: { ...formBody(values), ...(forId ? { editingId: forId } : {}) },
            conversationId: forGap.conversationId,
          })
    if (n !== seq.current) return
    setTesting(false)
    // 그 사이 내용이 바뀌었으면 버린다
    if (keyRef.current !== sentKey) return
    setChosenId(null)
    setTest({ key: sentKey, kind, outcome })
    requestAnimationFrame(() => resultRef.current?.scrollIntoView?.({ block: 'nearest' }))
  }

  function change(patch: Partial<KnowledgeForm>) {
    setForm((f) => ({ ...f, ...patch }))
    if (Object.keys(patch).some((k) => k !== 'brandId')) {
      setContacts(null)
      setConfirmed(false)
    }
  }

  function switchTo(id: string | null) {
    const item = items.find((i) => i.id === id)
    const next = item ? formFromItem(item) : newForm(gap)
    setTargetId(item?.id ?? null)
    setBaseline(next)
    setForm(next)
    setContacts(null)
    setConfirmed(false)
    setError(null)
    setSaved(false)
    unconfirmed.current = null
  }

  function requestSwitch(id: string | null) {
    if (busy || id === targetId) return
    if (dirty) setDiscard({ id })
    else switchTo(id)
  }

  function tryClose() {
    if (busy) return
    if (dirty) setDiscard('close')
    else onClose()
  }

  async function adopt(item: KnowledgeItem, created: boolean) {
    const next = formFromItem(item)
    setTargetId(item.id)
    setBaseline(next)
    setForm(next)
    setContacts(null)
    setConfirmed(false)
    setSaved(true)
    toast.success('저장했습니다')
    const nowResolved = created && item.visibility === 'INTERNAL'
    if (nowResolved) setResolved(true)
    await onReloadItems()
    // 새 내부 지식은 서버가 바로 해결로 기록했다 — 목록만 다시 읽는다
    if (nowResolved) void onReloadGaps()
    return next
  }

  /** 네트워크 오류로 끝난 새 항목 저장이 실제로는 됐는지 목록에서 찾는다 */
  async function findCreated(sent: ReturnType<typeof formBody>) {
    const list = await onReloadItems()
    if (!list) return undefined
    return (
      list.find(
        (i) =>
          i.sourceConversationId === gap.conversationId &&
          i.question === sent.question &&
          i.answer === sent.answer &&
          i.brandId === sent.brandId &&
          i.visibility === sent.visibility
      ) ?? null
    )
  }

  async function save() {
    setSaving(true)
    setError(null)
    // 앞선 테스트 응답은 버린다
    seq.current++
    setTesting(false)
    const fields = formBody(form)
    let id = targetId
    let created = id === null
    let next: { id: string; form: KnowledgeForm } | null = null
    const succeed = async (item: KnowledgeItem) => {
      unconfirmed.current = null
      next = { id: item.id, form: await adopt(item, created) }
    }
    const offline = () => setError('네트워크 연결을 확인한 뒤 다시 시도해 주세요.')
    try {
      if (created && unconfirmed.current) {
        // 고친 뒤 다시 눌러도 앞서 보낸 값으로 찾는다
        const found = await findCreated(unconfirmed.current)
        if (found === undefined) return offline()
        unconfirmed.current = null
        if (found) {
          const stored = formBody(formFromItem(found))
          if (JSON.stringify(stored) === JSON.stringify(fields)) return await succeed(found)
          // 앞선 저장은 됐다 — 고친 글은 새로 만들지 않고 그 항목에 덮어쓴다
          id = found.id
          created = false
          setTargetId(found.id)
          setBaseline(formFromItem(found))
          if (found.visibility === 'INTERNAL') setResolved(true)
        }
      }
      let res: Response
      try {
        res = await fetch(created ? '/api/d/inquiry/knowledge' : `/api/d/inquiry/knowledge/${id}`, {
          method: created ? 'POST' : 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...fields,
            ...(confirmed ? { confirmContacts: true } : {}),
            // 새 공개 항목은 다시 테스트한 뒤 해결한다. 새 내부 지식은 바로 해결
            ...(created
              ? {
                  sourceConversationId: gap.conversationId,
                  ...(fields.visibility === 'PUBLIC'
                    ? { deferGapResolve: true }
                    : { gapAt: gap.gapAt }),
                }
              : {}),
          }),
        })
      } catch {
        if (!created) return offline()
        const found = await findCreated(fields)
        if (found) return await succeed(found)
        unconfirmed.current = fields
        return offline()
      }
      const data = (await res.json().catch(() => null)) as
        | (SaveErrorBody & { item?: KnowledgeItem; gapAt?: string | null })
        | null
      if (res.ok && data?.item) return await succeed(data.item)
      if (res.status === 422 && data?.code === 'CONTACTS_CONFIRM') {
        setContacts(data.contacts ?? [])
        return
      }
      if (data?.code === 'GAP_STALE') {
        if (await refreshStale(data.gapAt)) setError(data.message!)
        return
      }
      setError(saveErrorMessage(res.status, data, brands))
    } finally {
      setSaving(false)
      // 잠금을 푼 뒤 저장한 값으로 한 번 테스트한다
      const done = next as { id: string; form: KnowledgeForm } | null
      if (done && gapTestable && done.form.visibility === 'PUBLIC') {
        if (!hasTemplatePlaceholder(done.form.answer)) void runTest('gap', gap, done.id, done.form)
      }
    }
  }

  /** 남은 gap 이 있으면 새 시각으로 바꾸고 true — 입력은 그대로 둔다 */
  async function refreshStale(gapAt: string | null | undefined) {
    if (gapAt === null) {
      onGone()
      return false
    }
    setTest(null)
    // 목록 새로 고침만 믿지 않는다 — 다른 페이지로 밀렸어도 응답의 시각을 쓴다
    await onReloadGaps()
    if (gapAt) onGapAt(gapAt)
    return true
  }

  async function handle(body: Record<string, unknown>, message: string) {
    if (busy) return
    setPending(true)
    const res = await patchGap(gap.conversationId, body)
    if (res.ok) return onDone(message)
    if (res.code === 'GAP_STALE') {
      if (await refreshStale(res.gapAt)) toast.error(res.message)
    } else if (res.status === 409) {
      setTest(null)
      const fresh = (await onReloadGaps()) ?? gap
      // 근거 항목 해결이 거절됐으면 지금 지식으로 다시 판정한다
      if (body.itemId && !dirty) void runTest('gap', fresh, targetId, form)
    }
    setPending(false)
  }

  const ignore = () => void handle({ handled: true, gapAt: gap.gapAt }, '목록에서 뺐어요')

  async function suggestTopic() {
    setSuggest({ loading: true })
    try {
      const res = await fetch(`/api/d/inquiry/knowledge/gaps/${gap.conversationId}/topic`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answer: form.answer.slice(0, MAX_A) }),
      })
      setSuggest(res.ok ? ((await res.json()) as Suggest) : {})
    } catch {
      setSuggest({})
    }
  }

  const suggestFailed =
    suggest && !suggest.loading && !suggest.topic
      ? (suggest.message ?? '지금은 주제를 추천할 수 없어요')
      : null
  const topicExtra = targetId === null && gap.summary && (
    <div className="flex flex-wrap items-center gap-2 text-xs" aria-live="polite">
      {suggest?.topic ? (
        <>
          <span>추천: {suggest.topic}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={TOUCH}
            disabled={busy}
            onClick={() => change({ question: suggest.topic! })}
          >
            적용
          </Button>
        </>
      ) : (
        <>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={TOUCH}
            disabled={busy || suggest?.loading}
            aria-busy={suggest?.loading}
            onClick={() => void suggestTopic()}
          >
            {suggest?.loading && <Loader2 className="animate-spin" aria-hidden />}
            주제 추천
          </Button>
          {suggestFailed && <span className="text-muted-foreground">{suggestFailed}</span>}
        </>
      )}
    </div>
  )

  const stale = test !== null && test.key !== key
  const outcome = test?.outcome
  const candidates =
    test?.kind === 'gap' && outcome?.kind === 'answer' ? (outcome.resolveItemIds ?? []) : []
  const itemId = chosenId ?? (targetId && candidates.includes(targetId) ? targetId : candidates[0])
  const canResolveByItem = !stale && !resolved && !dirty && !!itemId
  // 테스트할 수 없는 유형은 저장 뒤 항목 지정 없이 해결한다
  const canResolvePlain = !gapTestable && saved && !resolved && !dirty

  return (
    <>
      <Sheet open onOpenChange={(open) => !open && tryClose()}>
        <SheetContent
          className="w-full gap-0 p-0 sm:max-w-[560px]"
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            restoreFocus()
          }}
        >
          <SheetHeader className="border-b px-4 pr-12 sm:px-6 sm:pr-12">
            <Badge variant={faq ? 'default' : 'secondary'}>
              {faq ? 'FAQ 답 없음' : `확인 필요 ${gap.missingInfo.length}건`}
            </Badge>
            <SheetTitle className="break-words">{gap.summary ?? '요약 없음'}</SheetTitle>
            <SheetDescription className="text-xs">
              {categoryLabel} · {brandLabel(brands, gap.brandId)} ·{' '}
              {formatInquiryDateTime(gap.createdAt)}{' '}
              <Link
                href={getInquiryConversationPath(gap.conversationId)}
                className="ml-1 inline-block py-1 text-foreground underline underline-offset-2"
              >
                문의 보기
              </Link>
            </SheetDescription>
          </SheetHeader>

          <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-4 py-4 text-sm sm:px-6">
            {!faq && gap.missingInfo.length > 0 && (
              <section className="rounded-md border bg-muted/40 p-3">
                <h3 className="text-xs font-medium text-muted-foreground">
                  답장 초안에서 확인이 필요했던 내용
                </h3>
                <ul className="list-disc pl-5">
                  {gap.missingInfo.map((m, i) => (
                    <li key={i} className="break-words">
                      {m}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {cards.length > 0 && (
              <section className="space-y-2" aria-labelledby="gap-similar">
                <h3 id="gap-similar" className="font-medium">
                  비슷한 기존 항목{' '}
                  <span className="text-xs text-muted-foreground">· {cards.length}개</span>
                </h3>
                {cards.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={c.id === targetId}
                    disabled={busy}
                    onClick={() => requestSwitch(c.id)}
                    className={cn(
                      'block w-full rounded-md border px-3 py-2 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50',
                      c.id === targetId
                        ? 'border-foreground ring-1 ring-foreground'
                        : 'hover:bg-muted/50'
                    )}
                  >
                    <span className="font-medium">{c.question}</span>{' '}
                    <span className="text-xs text-muted-foreground">
                      {c.visibility === 'PUBLIC' ? '공개 FAQ' : '내부 지식'} ·{' '}
                      {brandLabel(brands, c.brandId)}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">{c.answer}</span>
                  </button>
                ))}
                {targetId !== null && (
                  <p className="text-xs text-muted-foreground">
                    맞는 항목이 없으면{' '}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => requestSwitch(null)}
                      className={cn('underline underline-offset-2', TOUCH)}
                    >
                      새 항목으로 추가
                    </button>
                  </p>
                )}
              </section>
            )}

            <section aria-labelledby="gap-form">
              <h3 id="gap-form" className="mb-2 font-medium">
                {targetId === null ? '새 항목 추가' : `「${baseline.question}」 고치기`}
              </h3>
              {/* 저장 중에는 입력을 잠근다 */}
              <fieldset disabled={busy} className="min-w-0 space-y-4">
                <KnowledgeFields
                  form={form}
                  onChange={change}
                  items={items}
                  editingId={targetId ?? undefined}
                  brands={brands}
                  contacts={contacts}
                  confirmed={confirmed}
                  onConfirmed={setConfirmed}
                  topicExtra={topicExtra}
                  lockPublic={faq && targetId !== null && baseline.visibility === 'PUBLIC'}
                />
              </fieldset>
              {dirty && (
                <p className="mt-2 text-xs text-muted-foreground">
                  고친 부분은 저장 전까지 이 화면에만 있어요
                </p>
              )}
              {error && (
                <p role="alert" className="mt-2 text-destructive">
                  {error}
                </p>
              )}
            </section>

            <section ref={resultRef} className="space-y-2" aria-labelledby="gap-test">
              <h3 id="gap-test" className="font-medium">
                테스트 <span className="text-xs text-muted-foreground">· 저장하지 않아도 돼요</span>
              </h3>
              {blocked && <p className="text-xs text-muted-foreground">{blocked}</p>}
              <div aria-live="polite">
                {testing && <p className="text-muted-foreground">테스트하는 중…</p>}
                {test && outcome && !testing && (
                  <div className="space-y-2 rounded-md border bg-muted/40 p-3">
                    {stale && (
                      <p className="font-medium">내용이 바뀌었어요. 다시 테스트해 주세요</p>
                    )}
                    <div className={cn(stale && 'opacity-50')}>
                      <TestOutcomeView
                        outcome={outcome}
                        draftNotes={test.kind === 'draft'}
                        {...(test.kind === 'gap'
                          ? {
                              passTitle: '지금 지식으로 답할 수 있어요',
                              handoffTitle: '아직 담당자에게 넘어가요',
                            }
                          : {})}
                      />
                    </div>
                    {!stale && outcome.kind === 'answer' && (
                      <>
                        {test.kind === 'draft' && gapTestable && dirty && (
                          <p>저장하면 해결할 수 있어요</p>
                        )}
                        {test.kind === 'gap' && candidates.length === 0 && (
                          <p>답은 나왔지만 근거 항목을 못 찾았어요</p>
                        )}
                      </>
                    )}
                    {canResolveByItem && candidates.length > 1 && (
                      <Select value={itemId} onValueChange={setChosenId}>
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
                  </div>
                )}
              </div>
              {resolved && <p>이 질문은 해결됨으로 기록했어요</p>}
            </section>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t px-4 py-3 sm:px-6">
            {!resolved && (
              <Button
                variant="ghost"
                className={cn('mr-auto', TOUCH)}
                disabled={busy}
                onClick={() => (dirty ? setDiscard('ignore') : ignore())}
              >
                무시
              </Button>
            )}
            {(canResolveByItem || canResolvePlain) && (
              <Button
                variant="secondary"
                className={TOUCH}
                disabled={busy}
                onClick={() =>
                  void handle(
                    canResolveByItem && outcome && 'snapshotHash' in outcome
                      ? {
                          handled: true,
                          itemId,
                          gapAt: outcome.gapAt,
                          snapshotHash: outcome.snapshotHash,
                        }
                      : { handled: true, gapAt: gap.gapAt },
                    '해결됨으로 처리했어요'
                  )
                }
              >
                해결됨으로 처리
              </Button>
            )}
            <Button
              variant="outline"
              className={TOUCH}
              disabled={!canTest}
              aria-busy={testing}
              onClick={() => void runTest(useGapTest ? 'gap' : 'draft', gap, targetId, form)}
            >
              {testing && <Loader2 className="animate-spin" aria-hidden />}
              테스트
            </Button>
            <Button
              className={TOUCH}
              // 고친 것이 없는 기존 항목은 저장할 것이 없다
              disabled={
                !canSaveForm(form) || busy || (!!contacts && !confirmed) || (!!targetId && !dirty)
              }
              onClick={() => void save()}
            >
              {saving && <Loader2 className="animate-spin" aria-hidden />}
              저장
            </Button>
          </div>
        </SheetContent>
      </Sheet>

      <AlertDialog open={discard !== null} onOpenChange={(o) => !o && setDiscard(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {discard === 'close'
                ? '저장하지 않고 닫을까요?'
                : discard === 'ignore'
                  ? '저장하지 않고 무시할까요?'
                  : '저장하지 않고 바꿀까요?'}
            </AlertDialogTitle>
            <AlertDialogDescription>입력한 내용이 사라집니다.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>계속 작성</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (discard === 'close') onClose()
                else if (discard === 'ignore') ignore()
                else if (discard) switchTo(discard.id)
                setDiscard(null)
              }}
            >
              {discard === 'close' ? '닫기' : discard === 'ignore' ? '무시' : '바꾸기'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
