'use client'

import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import Link from 'next/link'
import { ChevronRight, Loader2 } from 'lucide-react'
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
import { Button, buttonVariants } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { getInquiryConversationPath } from '@/lib/deck-routes'
import {
  hasTemplatePlaceholder,
  KNOWLEDGE_ANSWER_TEMPLATE,
  publicTotalAfterEdit,
} from '@/lib/inquiry/knowledge-text'
import { InquiryKnowledgeTestPanel, TOUCH } from './inquiry-knowledge-test-panel'
import type { Brand, KnowledgeGap, KnowledgeItem, Visibility } from './inquiry-knowledge'

export type EditorTarget = {
  item?: KnowledgeItem
  gap?: KnowledgeGap
  /** 답 못한 질문의 「항목 보강」 — 새 항목을 저장해도 그 질문은 처리하지 않는다 */
  reinforce?: boolean
  /** 저장에 성공했을 때만 */
  onSaved?: () => void
}

const COMMON = '__common__'
const MAX_Q = 200
const MAX_A = 2000

const WRITING_RULES = [
  <>
    주제 하나 = 항목 하나예요. <strong>단, 금액이 있는 항목은 짧게 따로 써 주세요.</strong> 금액이
    든 답은 그 항목 안내 내용 전체가 그대로 나가고 600자를 넘으면 담당자에게 넘어가요.
  </>,
  '고객에게 할 말을 완성된 문장으로 써 주세요. 근거 문장이 10자보다 짧으면 자동 답변이 안 돼요.',
  '한 문장에 사실 하나만 담고, 목록으로 쓰는 걸 권해요.',
  '숫자·금액·링크는 정확한 값으로 써 주세요.',
  '경우가 나뉘면 경우별로 써 주세요.',
  '못 해 주는 것도 적어 주세요.',
  '직원만 알아야 할 판단은 내부 항목에 써 주세요.',
  <strong key="promise">
    견적·할인·납기·배송일·출고일·재고·계약·보장·환불 가능이 답에 들어가면 늘 담당자에게 넘어가요.
  </strong>,
]

type ErrBody = {
  code?: string
  message?: string
  brandId?: string | null
  visibility?: Visibility
  length?: number
}

export function InquiryKnowledgeEditor({
  target,
  items,
  brands,
  onClose,
  onChanged,
}: {
  target: EditorTarget | null
  items: KnowledgeItem[]
  brands: Brand[]
  onClose: () => void
  onChanged: () => void
}) {
  if (!target) return null
  return (
    <EditorDialog
      key={target.item?.id ?? target.gap?.conversationId ?? 'new'}
      target={target}
      items={items}
      brands={brands}
      onClose={onClose}
      onChanged={onChanged}
    />
  )
}

function EditorDialog({
  target,
  items,
  brands,
  onClose,
  onChanged,
}: {
  target: EditorTarget
  items: KnowledgeItem[]
  brands: Brand[]
  onClose: () => void
  onChanged: () => void
}) {
  const { item, gap, reinforce, onSaved } = target
  const answerRef = useRef<HTMLTextAreaElement>(null)
  // 고객 유래 텍스트(요약·확인 필요)는 입력칸에 채우지 않는다 — 출처 블록에만 보인다
  const initial = {
    visibility: (item?.visibility ??
      (gap?.reason === 'MISSING_INFO' ? 'INTERNAL' : 'PUBLIC')) as Visibility,
    brandId: item ? (item.brandId ?? COMMON) : gap ? (gap.brandId ?? COMMON) : COMMON,
    question: item?.question ?? '',
    answer: item?.answer ?? '',
  }
  const [visibility, setVisibility] = useState(initial.visibility)
  const [brandId, setBrandId] = useState(initial.brandId)
  const [question, setQuestion] = useState(initial.question)
  const [answer, setAnswer] = useState(initial.answer)
  const [contacts, setContacts] = useState<string[] | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmClose, setConfirmClose] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const dirty =
    visibility !== initial.visibility ||
    brandId !== initial.brandId ||
    question !== initial.question ||
    answer !== initial.answer
  const tooLong = answer.length > MAX_A
  const canSave =
    question.trim() !== '' &&
    answer.trim() !== '' &&
    !tooLong &&
    !hasTemplatePlaceholder(answer) &&
    !saving &&
    (!contacts || confirmed)

  const realBrand = brandId === COMMON ? null : brandId
  const publicTotal =
    visibility === 'PUBLIC'
      ? publicTotalAfterEdit(items, {
          editingId: item?.id,
          brandId: realBrand,
          visibility,
          question: question.trim(),
          answer: answer.trim(),
        })
      : null

  const brandName = (id: string | null) =>
    id === null ? '공통' : (brands.find((b) => b.id === id)?.name ?? '-')

  function resetConfirm() {
    setContacts(null)
    setConfirmed(false)
  }

  // 빈 칸이면 틀만, 내용이 있으면 빈 줄 하나 두고 덧붙인 뒤 첫 자리표시자를 선택한다
  function insertTemplate() {
    const head = answer.trim() ? `${answer.trimEnd()}\n\n` : ''
    flushSync(() => setAnswer(head + KNOWLEDGE_ANSWER_TEMPLATE))
    resetConfirm()
    const first = /<[^>]+>/.exec(KNOWLEDGE_ANSWER_TEMPLATE)!
    const start = head.length + first.index
    answerRef.current?.focus()
    answerRef.current?.setSelectionRange(start, start + first[0].length)
  }

  function tryClose() {
    if (saving) return
    if (dirty) setConfirmClose(true)
    else onClose()
  }

  function errorMessage(status: number, b: ErrBody | null): string {
    if (b?.code === 'KNOWLEDGE_LIMIT')
      return '항목은 최대 300개까지 저장할 수 있습니다. 안 쓰는 항목을 지워 주세요.'
    if (b?.code === 'KNOWLEDGE_TOTAL') {
      const n = (b.length ?? 0).toLocaleString()
      const name = brandName(b.brandId ?? null)
      if (b.visibility === 'INTERNAL')
        return `${name}의 내부 지식이 ${n}자로 20,000자를 넘습니다. 다른 항목을 줄여 주세요`
      return b.brandId == null
        ? `공통 공개 FAQ가 ${n}자로 10,000자를 넘습니다. 다른 항목을 줄여 주세요`
        : `${name} 고객이 보는 공개 FAQ가 ${n}자로 10,000자를 넘습니다. 다른 항목을 줄여 주세요`
    }
    if (status === 400 && b?.message) return b.message
    return '저장하지 못했습니다. 입력값을 확인해 주세요.'
  }

  async function save() {
    setSaving(true)
    setError(null)
    const body: Record<string, unknown> = {
      visibility,
      brandId: brandId === COMMON ? null : brandId,
      question: question.trim(),
      answer: answer.trim(),
    }
    if (confirmed) body.confirmContacts = true
    if (!item && gap) {
      body.sourceConversationId = gap.conversationId
      if (reinforce) body.deferGapResolve = true
    }
    try {
      const res = await fetch(
        item ? `/api/d/inquiry/knowledge/${item.id}` : '/api/d/inquiry/knowledge',
        {
          method: item ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      )
      if (res.ok) {
        toast.success('저장했습니다')
        onChanged()
        onClose()
        onSaved?.()
        return
      }
      const b = (await res.json().catch(() => null)) as (ErrBody & { contacts?: string[] }) | null
      if (res.status === 422 && b?.code === 'CONTACTS_CONFIRM') {
        setContacts(b.contacts ?? [])
        return
      }
      setError(errorMessage(res.status, b))
    } catch {
      setError('네트워크 연결을 확인한 뒤 다시 시도해 주세요.')
    } finally {
      setSaving(false)
    }
  }

  async function remove() {
    if (!item) return
    setConfirmDelete(false)
    setSaving(true)
    try {
      const res = await fetch(`/api/d/inquiry/knowledge/${item.id}`, { method: 'DELETE' })
      if (!res.ok) throw new Error()
      toast.success('삭제했습니다')
      onChanged()
      onClose()
    } catch {
      setError('삭제하지 못했습니다. 잠시 후 다시 시도해 주세요.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <Dialog open onOpenChange={(o) => !o && tryClose()}>
        <DialogContent className="flex max-h-[90vh] flex-col overflow-hidden sm:max-w-xl lg:max-w-4xl">
          <DialogHeader>
            <DialogTitle>{item ? '항목 수정' : '항목 추가'}</DialogTitle>
            <DialogDescription>
              공개 FAQ는 고객 대화창 AI가 그대로 답에 쓰고, 내부 지식은 답장 초안에만 씁니다.
              {(item?.resolvedGapCount ?? 0) > 0 && ` · 해결한 질문 ${item!.resolvedGapCount}건`}
            </DialogDescription>
          </DialogHeader>

          <div className="-mx-1 min-h-0 flex-1 space-y-4 overflow-y-auto px-1 py-1">
            {gap && (
              <div
                className="space-y-1 rounded-md border bg-muted/40 p-3 text-sm"
                aria-label="출처"
              >
                <p className="text-xs font-medium text-muted-foreground">출처 문의</p>
                <p>{gap.summary ?? '요약 없음'}</p>
                {gap.missingInfo.length > 0 && (
                  <ul className="list-disc pl-5 text-xs text-muted-foreground">
                    {gap.missingInfo.map((m, i) => (
                      <li key={i}>{m}</li>
                    ))}
                  </ul>
                )}
                <Link
                  href={getInquiryConversationPath(gap.conversationId)}
                  className="text-xs underline underline-offset-2"
                >
                  문의 보기
                </Link>
              </div>
            )}

            <div className="grid gap-6 text-sm lg:grid-cols-2">
              <div className="min-w-0 space-y-4">
                <fieldset className="space-y-1.5">
                  <legend className="text-sm font-medium">구분</legend>
                  <div className="flex flex-wrap gap-4">
                    {(['PUBLIC', 'INTERNAL'] as const).map((v) => (
                      <label key={v} className={cn('flex items-center gap-2', TOUCH)}>
                        <input
                          type="radio"
                          name="knowledge-visibility"
                          className="size-4 accent-primary"
                          checked={visibility === v}
                          onChange={() => {
                            setVisibility(v)
                            resetConfirm()
                          }}
                        />
                        {v === 'PUBLIC' ? '공개 FAQ' : '내부 지식'}
                      </label>
                    ))}
                  </div>
                </fieldset>

                <div className="space-y-1.5">
                  <Label htmlFor="kb-brand">브랜드</Label>
                  <Select value={brandId} onValueChange={setBrandId}>
                    <SelectTrigger id="kb-brand" className={cn('w-full sm:w-64', TOUCH)}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={COMMON}>공통 (모든 브랜드)</SelectItem>
                      {brands.map((b) => (
                        <SelectItem key={b.id} value={b.id}>
                          {b.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="kb-question">주제</Label>
                  <Input
                    id="kb-question"
                    aria-describedby="kb-question-hint"
                    value={question}
                    maxLength={MAX_Q}
                    onChange={(e) => {
                      setQuestion(e.target.value)
                      resetConfirm()
                    }}
                  />
                  <p id="kb-question-hint" className="text-xs text-muted-foreground">
                    고객이 묻는 주제 하나. 예: 배송 기간
                  </p>
                </div>

                <Collapsible>
                  <CollapsibleTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className={cn('-ml-2 [&[data-state=open]>svg]:rotate-90', TOUCH)}
                    >
                      <ChevronRight className="transition-transform" aria-hidden />
                      작성 도움말
                    </Button>
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                      {WRITING_RULES.map((rule, i) => (
                        <li key={i}>{rule}</li>
                      ))}
                    </ul>
                  </CollapsibleContent>
                </Collapsible>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="kb-answer">안내 내용</Label>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className={TOUCH}
                      onClick={insertTemplate}
                    >
                      틀 넣기
                    </Button>
                  </div>
                  <Textarea
                    id="kb-answer"
                    ref={answerRef}
                    rows={8}
                    value={answer}
                    aria-invalid={tooLong}
                    onChange={(e) => {
                      setAnswer(e.target.value)
                      resetConfirm()
                    }}
                  />
                  {hasTemplatePlaceholder(answer) && (
                    <p className="text-xs text-destructive">
                      틀의 &lt;…&gt; 자리를 채워 주세요. 채우기 전에는 저장할 수 없어요
                    </p>
                  )}
                  <p
                    className={cn(
                      'flex justify-between gap-2 text-xs',
                      tooLong ? 'text-destructive' : 'text-muted-foreground'
                    )}
                  >
                    <span>
                      {tooLong ? '2,000자를 넘었습니다. 여러 항목으로 나눠 저장해 주세요' : ''}
                    </span>
                    <span className="tabular-nums">
                      {answer.length}/{MAX_A}
                    </span>
                  </p>
                </div>

                {publicTotal !== null && (
                  <p
                    className={cn(
                      'text-xs tabular-nums',
                      publicTotal > 10000 ? 'text-destructive' : 'text-muted-foreground'
                    )}
                  >
                    {realBrand === null
                      ? '모든 브랜드 공통 공개 FAQ'
                      : `${brandName(realBrand)} 고객이 보는 공개 FAQ`}{' '}
                    {publicTotal.toLocaleString()} / 10,000자
                  </p>
                )}

                {contacts && (
                  <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-900">
                    <p className="text-xs break-all">
                      이메일·전화번호가 들어 있습니다: {contacts.join(', ')}
                    </p>
                    <label className="flex items-start gap-2">
                      <Checkbox
                        checked={confirmed}
                        onCheckedChange={(c) => setConfirmed(c === true)}
                        className="mt-0.5"
                      />
                      <span>고객 연락처가 아니라 회사 대표 연락처입니다</span>
                    </label>
                  </div>
                )}

                {error && (
                  <p role="alert" className="text-sm text-destructive">
                    {error}
                  </p>
                )}
              </div>
              <div className="min-w-0 border-t pt-4 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-6">
                <InquiryKnowledgeTestPanel
                  draft={{
                    editingId: item?.id,
                    visibility,
                    brandId: realBrand,
                    question,
                    answer,
                  }}
                  brands={brands}
                  source={gap}
                />
              </div>
            </div>
          </div>

          <DialogFooter className="gap-2 sm:justify-between">
            {item ? (
              <Button
                variant="ghost"
                className={cn('text-destructive hover:text-destructive', TOUCH)}
                disabled={saving}
                onClick={() => setConfirmDelete(true)}
              >
                삭제
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button variant="outline" className={TOUCH} onClick={tryClose}>
                취소
              </Button>
              <Button className={TOUCH} disabled={!canSave} onClick={() => void save()}>
                {saving && <Loader2 className="animate-spin" aria-hidden />}
                저장
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmClose} onOpenChange={setConfirmClose}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>저장하지 않고 닫을까요?</AlertDialogTitle>
            <AlertDialogDescription>입력한 내용이 사라집니다.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>계속 작성</AlertDialogCancel>
            <AlertDialogAction onClick={onClose}>닫기</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>이 항목을 삭제할까요?</AlertDialogTitle>
            <AlertDialogDescription>삭제하면 되돌릴 수 없습니다.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              onClick={() => void remove()}
            >
              삭제
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
