'use client'

import { useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { ChevronRight, Info } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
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
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import {
  hasTemplatePlaceholder,
  KNOWLEDGE_ANSWER_TEMPLATE,
  publicTotalAfterEdit,
} from '@/lib/inquiry/knowledge-text'
import { TOUCH } from './inquiry-knowledge-test-panel'
import type { Brand, KnowledgeItem, Visibility } from './inquiry-knowledge'

// 항목 편집 창과 답 못한 질문 패널이 함께 쓰는 입력 칸·저장 오류 문구

export const COMMON = '__common__'
const MAX_Q = 200
export const MAX_A = 2000

export type KnowledgeForm = {
  visibility: Visibility
  brandId: string
  question: string
  answer: string
}

export const formFromItem = (item: KnowledgeItem): KnowledgeForm => ({
  visibility: item.visibility,
  brandId: item.brandId ?? COMMON,
  question: item.question,
  answer: item.answer,
})

/** 저장 요청 본문 */
export const formBody = (form: KnowledgeForm) => ({
  visibility: form.visibility,
  brandId: form.brandId === COMMON ? null : form.brandId,
  question: form.question.trim(),
  answer: form.answer.trim(),
})

export const canSaveForm = (form: KnowledgeForm) =>
  form.question.trim() !== '' &&
  form.answer.trim() !== '' &&
  form.answer.length <= MAX_A &&
  !hasTemplatePlaceholder(form.answer)

export const brandLabel = (brands: Brand[], id: string | null) =>
  id === null ? '공통' : (brands.find((b) => b.id === id)?.name ?? '-')

export type SaveErrorBody = {
  code?: string
  message?: string
  contacts?: string[]
  brandId?: string | null
  visibility?: Visibility
  length?: number
}

export function saveErrorMessage(status: number, b: SaveErrorBody | null, brands: Brand[]): string {
  if (b?.code === 'KNOWLEDGE_LIMIT')
    return '항목은 최대 300개까지 저장할 수 있습니다. 안 쓰는 항목을 지워 주세요.'
  if (b?.code === 'KNOWLEDGE_TOTAL') {
    const n = (b.length ?? 0).toLocaleString()
    const name = brandLabel(brands, b.brandId ?? null)
    if (b.visibility === 'INTERNAL')
      return `${name}의 내부 지식이 ${n}자로 20,000자를 넘습니다. 다른 항목을 줄여 주세요`
    return b.brandId == null
      ? `공통 공개 FAQ가 ${n}자로 10,000자를 넘습니다. 다른 항목을 줄여 주세요`
      : `${name} 고객이 보는 공개 FAQ가 ${n}자로 10,000자를 넘습니다. 다른 항목을 줄여 주세요`
  }
  if (status === 400 && b?.message) return b.message
  return '저장하지 못했습니다. 입력값을 확인해 주세요.'
}

const VISIBILITY = {
  PUBLIC: {
    label: '공개 FAQ',
    tip: '고객 대화창 AI가 고객에게 그대로 답할 때 쓰고, 답장 초안에도 씁니다',
  },
  INTERNAL: {
    label: '내부 지식',
    tip: '고객에게 직접 보이지 않고, 직원이 보낼 답장 초안에만 씁니다',
  },
} as const

function VisibilityTip({ visibility }: { visibility: Visibility }) {
  const [open, setOpen] = useState(false)
  const { label, tip } = VISIBILITY[visibility]
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`${label} 설명`}
          // 터치에는 hover 가 없다 — 눌러서 연다(preventDefault 로 Radix 의 닫기를 막는다)
          onClick={(e) => {
            e.preventDefault()
            setOpen(true)
          }}
          className="relative inline-flex size-6 items-center justify-center rounded-full text-muted-foreground after:absolute after:-inset-2.5 after:content-[''] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:after:-inset-1"
        >
          <Info className="size-3.5" aria-hidden />
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">{tip}</TooltipContent>
    </Tooltip>
  )
}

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

export function KnowledgeFields({
  form,
  onChange,
  items,
  editingId,
  brands,
  contacts,
  confirmed,
  onConfirmed,
  topicExtra,
  lockPublic,
}: {
  form: KnowledgeForm
  onChange: (patch: Partial<KnowledgeForm>) => void
  items: KnowledgeItem[]
  editingId?: string
  brands: Brand[]
  contacts: string[] | null
  confirmed: boolean
  onConfirmed: (confirmed: boolean) => void
  /** 주제 칸 아래 — 주제 추천 */
  topicExtra?: ReactNode
  /** FAQ 답 없음에서 공개 항목을 고칠 때 — 내부 지식으로 못 바꾼다 */
  lockPublic?: boolean
}) {
  const answerRef = useRef<HTMLTextAreaElement>(null)
  const { visibility, brandId, question, answer } = form
  const tooLong = answer.length > MAX_A
  const realBrand = brandId === COMMON ? null : brandId
  const publicTotal =
    visibility === 'PUBLIC' ? publicTotalAfterEdit(items, { editingId, ...formBody(form) }) : null

  // 빈 칸이면 틀만, 내용이 있으면 빈 줄 하나 두고 덧붙인 뒤 첫 자리표시자를 선택한다
  function insertTemplate() {
    const head = answer.trim() ? `${answer.trimEnd()}\n\n` : ''
    flushSync(() => onChange({ answer: head + KNOWLEDGE_ANSWER_TEMPLATE }))
    const first = /<[^>]+>/.exec(KNOWLEDGE_ANSWER_TEMPLATE)!
    const start = head.length + first.index
    answerRef.current?.focus()
    answerRef.current?.setSelectionRange(start, start + first[0].length)
  }

  return (
    <>
      <fieldset className="space-y-1.5">
        <legend className="text-sm font-medium">구분</legend>
        <TooltipProvider>
          <div className="flex flex-wrap gap-4">
            {(['PUBLIC', 'INTERNAL'] as const).map((v) => (
              <div key={v} className="flex items-center gap-1">
                <label className={cn('flex items-center gap-2', TOUCH)}>
                  <input
                    type="radio"
                    name="knowledge-visibility"
                    className="size-4 accent-primary"
                    checked={visibility === v}
                    disabled={lockPublic && v === 'INTERNAL'}
                    onChange={() => onChange({ visibility: v })}
                  />
                  {VISIBILITY[v].label}
                </label>
                <VisibilityTip visibility={v} />
              </div>
            ))}
          </div>
        </TooltipProvider>
        {lockPublic && (
          <p className="text-xs text-muted-foreground">
            FAQ로 답하지 못한 질문은 공개 FAQ로만 해결돼요
          </p>
        )}
      </fieldset>

      <div className="space-y-1.5">
        <Label htmlFor="kb-brand">브랜드</Label>
        <Select value={brandId} onValueChange={(v) => onChange({ brandId: v })}>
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
          onChange={(e) => onChange({ question: e.target.value })}
        />
        <p id="kb-question-hint" className="text-xs text-muted-foreground">
          고객이 묻는 주제 하나. 예: 배송 기간
        </p>
        {topicExtra}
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
          onChange={(e) => onChange({ answer: e.target.value })}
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
          <span>{tooLong ? '2,000자를 넘었습니다. 여러 항목으로 나눠 저장해 주세요' : ''}</span>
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
            : `${brandLabel(brands, realBrand)} 고객이 보는 공개 FAQ`}{' '}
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
              onCheckedChange={(c) => onConfirmed(c === true)}
              className="mt-0.5"
            />
            <span>고객 연락처가 아니라 회사 대표 연락처입니다</span>
          </label>
        </div>
      )}
    </>
  )
}
