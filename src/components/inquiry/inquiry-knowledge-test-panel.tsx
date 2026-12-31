'use client'

import { useState } from 'react'
import Link from 'next/link'
import { AlertCircle, ArrowRight, Check, Loader2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { hasTemplatePlaceholder } from '@/lib/inquiry/knowledge-text'
import { errorCopy, handoffCopy, MODEL_PROMISE_NOTE } from '@/lib/inquiry/knowledge-test-copy'
import type { KnowledgeTestResult } from '@/lib/inquiry/knowledge-test'
import type { Brand, KnowledgeGap, Visibility } from './inquiry-knowledge'

const NO_BRAND = '__none__'
export const TOUCH = 'min-h-11 sm:min-h-8'

/** 테스트 API 응답. failed = 화면에서 만든 것(네트워크·400 등) */
export type TestOutcome =
  | (KnowledgeTestResult & {
      contactNotice?: boolean
      resolveItemIds?: string[]
      gapAt?: string
    })
  | { kind: 'failed'; message: string }

export async function requestTest(url: string, body?: unknown): Promise<TestOutcome> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      ...(body
        ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {}),
    })
    const data = await res.json().catch(() => null)
    // 요청 제한(429)도 {kind:'error'} 로 온다
    if (data?.kind) return data as TestOutcome
    const message: string | undefined = data?.message
    return {
      kind: 'failed',
      message:
        message && /[가-힣]/.test(message)
          ? message
          : '테스트하지 못했어요. 입력값을 확인하고 다시 해 주세요',
    }
  } catch {
    return { kind: 'failed', message: '네트워크 연결을 확인한 뒤 다시 시도해 주세요' }
  }
}

export function TestOutcomeView({
  outcome,
  passTitle = '자동으로 답해요',
  handoffTitle = '담당자에게 넘겨요',
  draftNotes,
}: {
  outcome: TestOutcome
  passTitle?: string
  handoffTitle?: string
  /** 편집 창(초안 테스트)에서만 「이 초안 / 다른 항목」을 구분한다 */
  draftNotes?: boolean
}) {
  if (outcome.kind === 'answer') {
    const byOther =
      draftNotes && !outcome.quotes.some((q) => q.isDraft) && outcome.quotes.some((q) => q.itemId)
    return (
      <div className="space-y-1.5">
        <Badge variant="outline">
          <Check aria-hidden /> {passTitle}
        </Badge>
        <p className="break-words whitespace-pre-wrap">{outcome.text}</p>
        {byOther && (
          <p className="font-medium text-amber-700 dark:text-amber-400">다른 항목이 답했어요</p>
        )}
        <ul className="space-y-1 text-xs text-muted-foreground">
          {outcome.quotes.map((q, i) => (
            <li key={i} className="break-words">
              「{q.text}」
              {q.isDraft ? ' — 이 초안' : q.itemTitle ? ` — 근거 항목: ${q.itemTitle}` : ''}
            </li>
          ))}
        </ul>
      </div>
    )
  }
  if (outcome.kind === 'handoff') {
    const copy = handoffCopy(outcome)
    return (
      <div className="space-y-1.5">
        <Badge variant="outline">
          <ArrowRight aria-hidden /> {handoffTitle}
        </Badge>
        <p className="break-words">{copy.message}</p>
        {outcome.modelPromise && <p>{MODEL_PROMISE_NOTE}</p>}
        {copy.fix && <p className="text-xs text-muted-foreground">{copy.fix}</p>}
        {copy.href && (
          <Link
            href={copy.href}
            className="inline-flex min-h-11 items-center text-sm underline underline-offset-2 sm:min-h-8"
          >
            {copy.linkLabel}
          </Link>
        )}
      </div>
    )
  }
  return (
    <div className="space-y-1.5">
      <Badge variant="outline">
        <AlertCircle aria-hidden /> 테스트 못 했어요
      </Badge>
      <p className="text-destructive">
        {outcome.kind === 'error' ? errorCopy(outcome.code) : outcome.message}
      </p>
    </div>
  )
}

export function InquiryKnowledgeTestPanel({
  draft,
  brands,
  source,
}: {
  draft: {
    editingId?: string
    visibility: Visibility
    brandId: string | null
    question: string
    answer: string
  }
  brands: Brand[]
  /** 답 못한 질문에서 연 편집 창 — 요약은 서버가 읽는다 */
  source?: KnowledgeGap
}) {
  const [mode, setMode] = useState<'summary' | 'typed'>(source?.summary ? 'summary' : 'typed')
  const [question, setQuestion] = useState('')
  const [scope, setScope] = useState(NO_BRAND)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<{ key: string; outcome: TestOutcome } | null>(null)

  const body = {
    draft: { ...draft, question: draft.question.trim(), answer: draft.answer.trim() },
    ...(mode === 'summary' && source
      ? { conversationId: source.conversationId }
      : {
          question: question.trim(),
          scopeBrandId: draft.brandId ?? (scope === NO_BRAND ? null : scope),
        }),
  }
  const key = JSON.stringify(body)
  const stale = result !== null && result.key !== key

  const internal = draft.visibility === 'INTERNAL'
  const blocked = internal
    ? '내부 항목은 고객 대화창이 쓰지 않아 테스트하지 않아요'
    : hasTemplatePlaceholder(draft.answer)
      ? '틀의 <…> 자리를 채운 뒤 테스트해 주세요'
      : null
  const ready =
    !blocked &&
    !running &&
    body.draft.question !== '' &&
    body.draft.answer !== '' &&
    draft.answer.length <= 2000 &&
    (mode === 'summary' || question.trim() !== '')

  async function run() {
    setRunning(true)
    const outcome = await requestTest('/api/d/inquiry/knowledge/test', body)
    setResult({ key, outcome })
    setRunning(false)
  }

  return (
    <section aria-labelledby="kb-test-title" className="space-y-3">
      <div>
        <h3 id="kb-test-title" className="font-medium">
          답변 테스트
        </h3>
        <p className="text-xs text-muted-foreground">
          저장 전 내용으로 고객 대화창과 같은 판정을 해 봐요
        </p>
      </div>

      {source?.summary && (
        <div role="radiogroup" aria-label="테스트 질문 종류" className="flex flex-wrap gap-x-4">
          {(['summary', 'typed'] as const).map((m) => (
            <label key={m} className={cn('flex items-center gap-2', TOUCH)}>
              <input
                type="radio"
                name="knowledge-test-mode"
                className="size-4 accent-primary"
                checked={mode === m}
                onChange={() => setMode(m)}
              />
              {m === 'summary' ? '이 문의 요약으로 테스트' : '직접 입력'}
            </label>
          ))}
        </div>
      )}

      {mode === 'typed' && (
        <>
          <div className="space-y-1.5">
            <Label htmlFor="kb-test-question">테스트 질문</Label>
            <Input
              id="kb-test-question"
              value={question}
              maxLength={1000}
              onChange={(e) => setQuestion(e.target.value)}
            />
          </div>
          {draft.brandId === null && (
            <div className="space-y-1.5">
              <Label htmlFor="kb-test-scope">테스트 범위</Label>
              <Select value={scope} onValueChange={setScope}>
                <SelectTrigger id="kb-test-scope" className={cn('w-full', TOUCH)}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_BRAND}>브랜드 없는 폼 (공통만)</SelectItem>
                  {brands.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </>
      )}

      <Button
        type="button"
        variant="secondary"
        className={cn('w-full lg:w-auto', TOUCH)}
        disabled={!ready}
        aria-busy={running}
        onClick={() => void run()}
      >
        {running && <Loader2 className="animate-spin" aria-hidden />}
        {result ? '다시 테스트' : '테스트하기'}
      </Button>
      {blocked && <p className="text-xs text-muted-foreground">{blocked}</p>}

      <div aria-live="polite">
        {result && (
          <div className="space-y-2 rounded-md border p-3">
            {stale && <p className="font-medium">내용이 바뀌었어요. 다시 테스트해 주세요</p>}
            <div className={cn(stale && 'opacity-50')}>
              <TestOutcomeView outcome={result.outcome} draftNotes />
            </div>
            {'contactNotice' in result.outcome && result.outcome.contactNotice && (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                공개 항목에 이메일·전화번호가 있어요. 저장할 때 회사 대표 연락처인지 확인해 주세요.
              </p>
            )}
          </div>
        )}
      </div>

      <div className="space-y-1 text-xs text-muted-foreground">
        <p>
          AI 답은 매번 조금씩 달라질 수 있어요. 실제 대화창은 하루 답변 한도와 폼 상태에 따라 접수로
          넘어갈 수도 있어요.
        </p>
        <p>테스트도 AI 사용량에 포함돼요</p>
      </div>
    </section>
  )
}
