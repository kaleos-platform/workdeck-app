'use client'

// 대화형 문의 화면 — 상태 기계(chat-machine)는 순수, 네트워크 호출은 여기서 한다.
import { useEffect, useReducer, useRef, useState } from 'react'
import { CheckCircle2, Loader2, SendHorizontal, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { LinkMarkdown } from '@/components/inquiry/link-markdown'
import {
  bodyText,
  buildSubmission,
  canSend,
  chatReducer,
  initialChatState,
  remainingChars,
  type Ask,
  type ChatState,
  type FaqResult,
} from '@/components/inquiry/chat/chat-machine'
import type { PublicInquiryForm } from '@/lib/inquiry/public-form'
import { cn } from '@/lib/utils'

const FAQ_TIMEOUT_MS = 10000
const FOLLOWUP_TIMEOUT_MS = 6000
const DEFAULT_COMPLETION = '문의가 접수되었어요. 확인 후 입력하신 이메일로 답변드릴게요.'

/** 이메일 일부만 보인다: hong@example.com → h***@example.com */
export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@')
  return `${local.slice(0, 1)}***@${domain}`
}

function newChatId(): string {
  try {
    return crypto.randomUUID()
  } catch {
    // 비보안 컨텍스트(http)에서는 randomUUID 가 없다
    const b = crypto.getRandomValues(new Uint8Array(16))
    b[6] = (b[6]! & 0x0f) | 0x40
    b[8] = (b[8]! & 0x3f) | 0x80
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
  }
}

async function postJson(url: string, body: unknown, timeoutMs: number) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    return await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    })
  } finally {
    clearTimeout(timer)
  }
}

function askValue(s: ChatState, a: Ask): string {
  if (a.kind === 'followup') return s.followupAnswers[a.key] ?? ''
  if (a.kind === 'question') {
    const v = s.values.answers[a.key]
    return v === undefined ? '' : v === true ? '예' : String(v)
  }
  return s.values[a.kind]
}

export function PublicInquiryChat(props: ChatProps) {
  return props.preview ? <ChatPreview form={props.form} /> : <LiveChat {...props} />
}

type ChatProps = {
  form: PublicInquiryForm
  token: string
  embed: boolean
  /** 떠 있는 버튼(embed.js launcher) 패널일 때만 — 닫기 메시지를 들어줄 부모가 있다 */
  launcher?: boolean
  source?: string
  /** 폼 편집 화면 미리보기 — 첫 화면만 그리고 요청·자동 스크롤을 하지 않는다 */
  preview?: boolean
}

/** 편집 화면 미리보기 — 첫 화면(인사말·칩·입력칸)만. 대화 상태·네트워크 없이 form 값으로 바로 그린다 */
function ChatPreview({ form }: { form: PublicInquiryForm }) {
  return (
    <div className="mx-auto flex h-[560px] w-full max-w-xl flex-col bg-background text-sm text-foreground">
      <header className="flex shrink-0 items-center gap-3 border-b px-4 py-5 sm:py-6">
        <h2 className="min-w-0 flex-1 truncate text-base font-semibold">
          {form.brand?.name ?? form.name}
        </h2>
      </header>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
        <Bubble role="bot">
          <LinkMarkdown text={form.chat.greeting} className="space-y-1" />
        </Bubble>
        <div className="flex flex-wrap gap-2">
          {form.chat.chips.map((c, i) => (
            <Button key={`${i}-${c.label}`} type="button" variant="outline" size="sm" disabled>
              {c.label}
            </Button>
          ))}
        </div>
      </div>
      <div className="shrink-0 space-y-2 border-t bg-background px-4 pt-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:pt-5 sm:pb-[calc(1.5rem+env(safe-area-inset-bottom))]">
        <p className="text-xs text-muted-foreground">미리보기에서는 대화가 진행되지 않습니다</p>
        <div className="flex items-center gap-2">
          <Input
            aria-label="메시지 입력"
            disabled
            placeholder="궁금한 점을 적어 주세요"
            className="text-base"
          />
          <Button type="button" size="icon" aria-label="보내기" disabled>
            <SendHorizontal />
          </Button>
        </div>
      </div>
    </div>
  )
}

function LiveChat({ form, token, launcher = false, source }: ChatProps) {
  const [s, dispatch] = useReducer(chatReducer, undefined, () =>
    initialChatState(form, { chatId: newChatId(), token, source })
  )
  const [draft, setDraft] = useState('')
  const [website, setWebsite] = useState('')
  const [bodyDraft, setBodyDraft] = useState<string | null>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const faqSent = useRef('')
  const followupSent = useRef('')
  const intakeSent = useRef('')
  const submitSent = useRef('')
  const base = `/api/inquiry-public/forms/${form.uuid}`

  const event = (type: 'resolved' | 'intake_started', chatId: string) => {
    void fetch(`${base}/chat-event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, chatId }),
    }).catch(() => {})
  }

  // FAQ 질문 — 실패·429·시간 초과는 모두 접수 대화로 넘긴다
  useEffect(() => {
    if (!s.loading) return
    const key = `${s.chatId}:${s.customerMessages.length}`
    if (faqSent.current === key) return
    faqSent.current = key
    const question = s.customerMessages.at(-1)!
    const history = s.faqTurns.slice(-3).map((t) => ({ q: t.q, a: t.a }))
    void (async () => {
      let result: FaqResult = { kind: 'intake', reason: 'unavailable' }
      try {
        const r = await postJson(
          `${base}/answer`,
          { chatId: s.chatId, token: s.token, question, ...(history.length ? { history } : {}) },
          FAQ_TIMEOUT_MS
        )
        if (r.ok) {
          const d = (await r.json()) as FaqResult
          if (d.kind === 'answer' && d.text && d.sig) result = d
          else if (d.kind === 'intake') result = d
        }
      } catch {
        /* intake */
      }
      dispatch({ type: 'faqResult', chatId: s.chatId, q: question, result })
    })()
  }, [s.loading, s.chatId, s.token, s.customerMessages, s.faqTurns, base])

  // 접수 시작 알림(익명 집계) + 필요한 정보 질문 — 실패는 모두 "질문 없음"
  useEffect(() => {
    if (s.step !== 'collect' || intakeSent.current === s.chatId) return
    intakeSent.current = s.chatId
    event('intake_started', s.chatId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.step, s.chatId])

  useEffect(() => {
    if (!s.followupPending || followupSent.current === s.chatId) return
    followupSent.current = s.chatId
    void (async () => {
      let questions: { id: string; question: string }[] = []
      try {
        const r = await postJson(
          `${base}/followup`,
          { body: bodyText(s), website, token: s.token },
          FOLLOWUP_TIMEOUT_MS
        )
        if (r.ok) {
          const d = (await r.json()) as { questions?: { id: string; question: string }[] }
          if (Array.isArray(d.questions)) questions = d.questions.slice(0, 3)
        }
      } catch {
        /* 질문 없음 */
      }
      dispatch({ type: 'followupLoaded', questions })
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.followupPending, s.chatId])

  // 접수 — 실패하면 같은 동의 카드에서 다시 시도
  useEffect(() => {
    if (!s.submitting) return
    const key = `${s.chatId}:${s.values.email}:${s.messages.length}`
    if (submitSent.current === key) return
    submitSent.current = key
    void (async () => {
      try {
        const r = await postJson(`${base}/submissions`, buildSubmission(s, website), 15000)
        if (r.ok) return dispatch({ type: 'submitOk', email: s.values.email })
        const msg =
          r.status === 429
            ? '접수가 몰려 지금은 보낼 수 없어요. 잠시 후 다시 시도해 주세요.'
            : r.status === 404
              ? '이 문의 창은 더 이상 사용할 수 없어요.'
              : r.status === 400
                ? '입력값을 확인해 주세요. 요약에서 고칠 수 있어요.'
                : '문의를 보내지 못했어요. 잠시 후 다시 시도해 주세요.'
        dispatch({ type: 'submitFail', message: msg, status: r.status })
      } catch {
        dispatch({ type: 'submitFail', message: '네트워크 연결을 확인한 뒤 다시 시도해 주세요.' })
      }
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.submitting])

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' })
  }, [s.messages.length, s.step, s.loading, s.followupPending])

  // 재시도 시 같은 key 로 막히지 않게 실패하면 비운다
  useEffect(() => {
    if (!s.submitting && s.submitError) submitSent.current = ''
  }, [s.submitting, s.submitError])

  const messageMode = !s.loading && (s.step === 'ask' || s.step === 'answered')
  const collectInput =
    s.step === 'collect' &&
    !s.followupPending &&
    s.current &&
    !(
      s.current.kind === 'question' &&
      (s.current.qtype === 'select' || s.current.qtype === 'checkbox')
    )
  const showComposer = messageMode || collectInput
  const remaining = remainingChars(s)
  const overLimit = messageMode && draft.trim().length > remaining
  const ask = s.current

  function submitDraft(e: React.FormEvent) {
    e.preventDefault()
    if (messageMode) {
      if (!canSend(s, draft)) return
      dispatch({ type: 'send', text: draft })
    } else {
      dispatch({ type: 'input', value: draft })
    }
    setDraft('')
  }

  const inputType = ask?.kind === 'email' ? 'email' : ask?.kind === 'phone' ? 'tel' : 'text'
  const inputMode =
    ask?.kind === 'email'
      ? 'email'
      : ask?.kind === 'phone'
        ? 'tel'
        : ask?.qtype === 'number'
          ? 'decimal'
          : undefined

  function reset() {
    setDraft('')
    setBodyDraft(null)
    dispatch({ type: 'reset', chatId: newChatId() })
  }

  return (
    <div className="mx-auto flex h-dvh w-full max-w-xl flex-col bg-background text-sm text-foreground">
      <header className="flex shrink-0 items-center gap-3 border-b px-4 py-5 sm:py-6">
        {form.brand?.logoUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={form.brand.logoUrl} alt="" className="size-8 rounded object-contain" />
        )}
        <h1 className="min-w-0 flex-1 truncate text-base font-semibold">
          {form.brand?.name ?? form.name}
        </h1>
        {launcher && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="닫기"
            onClick={() => window.parent.postMessage({ type: 'workdeck-inquiry:close' }, '*')}
          >
            <X aria-hidden />
          </Button>
        )}
      </header>

      <div
        role="log"
        aria-live="polite"
        aria-label="문의 대화"
        className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4"
      >
        <Bubble role="bot">
          <LinkMarkdown text={form.chat.greeting} className="space-y-1" />
        </Bubble>
        {s.messages.map((m, i) => (
          <Bubble key={i} role={m.role}>
            {m.role === 'bot' ? (
              <LinkMarkdown text={m.text} className="space-y-1" />
            ) : (
              <span className="break-words whitespace-pre-wrap">{m.text}</span>
            )}
            {m.auto && (
              <span className="mt-1 block text-xs text-muted-foreground">
                자동 답변 · 틀릴 수 있어요
              </span>
            )}
          </Bubble>
        ))}

        {s.step === 'ask' && s.customerMessages.length === 0 && !s.awaitingQuestion && (
          <div className="flex flex-wrap gap-2">
            {form.chat.chips.map((c, i) => (
              <Button
                key={`${i}-${c.label}`}
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  dispatch({ type: 'chip', label: c.label, categoryKey: c.categoryKey })
                }
              >
                {c.label}
              </Button>
            ))}
          </div>
        )}

        {(s.loading || s.followupPending) && (
          <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
            {s.loading ? '답변을 찾고 있어요…' : '확인할 내용을 보고 있어요…'}
          </p>
        )}

        {s.step === 'answered' && !s.loading && (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                event('resolved', s.chatId)
                dispatch({ type: 'resolved' })
              }}
            >
              해결됐어요
            </Button>
            <Button type="button" size="sm" onClick={() => dispatch({ type: 'leave' })}>
              문의 남기기
            </Button>
          </div>
        )}

        {s.step === 'collect' && ask && !s.followupPending && (
          <div className="flex flex-wrap gap-2">
            {ask.qtype === 'select' &&
              ask.options?.map((o) => (
                <Button
                  key={o}
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => dispatch({ type: 'input', value: o })}
                >
                  {o}
                </Button>
              ))}
            {ask.qtype === 'checkbox' &&
              ['예', '아니요'].map((o) => (
                <Button
                  key={o}
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => dispatch({ type: 'input', value: o })}
                >
                  {o}
                </Button>
              ))}
            {!ask.required && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => dispatch({ type: 'skip' })}
              >
                건너뛰기
              </Button>
            )}
          </div>
        )}
        {s.inputError && (
          <p role="alert" className="text-xs text-destructive">
            {s.inputError}
          </p>
        )}

        {s.step === 'summary' && (
          <div className="space-y-3 rounded-lg border bg-card p-4">
            <dl className="space-y-3">
              {s.categoryLabel && (
                <div>
                  <dt className="text-xs text-muted-foreground">유형</dt>
                  <dd>{s.categoryLabel}</dd>
                </div>
              )}
              <SummaryRow label="문의 내용" onEdit={() => setBodyDraft(bodyText(s))}>
                {bodyDraft === null ? (
                  <span className="break-words whitespace-pre-wrap">{bodyText(s)}</span>
                ) : (
                  <div className="space-y-2">
                    <Textarea
                      aria-label="문의 내용"
                      value={bodyDraft}
                      maxLength={5000}
                      onChange={(e) => setBodyDraft(e.target.value)}
                      rows={5}
                    />
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        size="sm"
                        disabled={!bodyDraft.trim()}
                        onClick={() => {
                          dispatch({ type: 'setBody', text: bodyDraft })
                          setBodyDraft(null)
                        }}
                      >
                        저장
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setBodyDraft(null)}
                      >
                        취소
                      </Button>
                    </div>
                  </div>
                )}
              </SummaryRow>
              {s.asks.map((a) => (
                <SummaryRow
                  key={a.key}
                  label={
                    a.kind === 'name'
                      ? '이름'
                      : a.kind === 'email'
                        ? '이메일'
                        : a.kind === 'company'
                          ? '소속(학교·기관·회사)'
                          : a.kind === 'phone'
                            ? '연락처'
                            : a.label
                  }
                  onEdit={() => dispatch({ type: 'edit', key: a.key })}
                >
                  {askValue(s, a) || <span className="text-muted-foreground">-</span>}
                </SummaryRow>
              ))}
            </dl>
            {s.submitError && (
              <p role="alert" className="text-xs text-destructive">
                {s.submitError}
              </p>
            )}
            <Button
              type="button"
              className="w-full"
              disabled={bodyDraft !== null}
              onClick={() => dispatch({ type: 'toConsent' })}
            >
              이대로 접수하기
            </Button>
          </div>
        )}

        {s.step === 'consent' && (
          <div className="space-y-3 rounded-lg border bg-card p-4">
            <p className="font-medium">개인정보 수집·이용 동의</p>
            <ul className="list-inside list-disc space-y-0.5 text-muted-foreground">
              <li>수집 항목: {form.consentItems.join(', ')}</li>
              <li>이용 목적: 문의 답변</li>
              <li>
                보관 기간: 문의 처리 완료일(미처리 시 접수일)부터 {form.retentionMonths}개월 뒤 파기
              </li>
            </ul>
            <p className="text-muted-foreground">
              동의를 거부할 수 있으며, 거부하면 문의를 접수할 수 없어요.
            </p>
            <ConsentCheck
              onAgree={(agree) => dispatch({ type: 'consent', agree })}
              onBack={() => dispatch({ type: 'backToSummary' })}
              submitting={s.submitting}
            />
            {s.submitError && (
              <p role="alert" className="text-xs text-destructive">
                {s.submitError}
              </p>
            )}
          </div>
        )}

        {s.step === 'declined' && (
          <div className="space-y-3">
            {form.chat.fallbackContact && (
              <Bubble role="bot">
                <LinkMarkdown text={form.chat.fallbackContact} className="space-y-1" />
              </Bubble>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" onClick={() => dispatch({ type: 'reconsider' })}>
                다시 동의하기
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={reset}>
                다른 문의하기
              </Button>
            </div>
          </div>
        )}

        {s.step === 'done' && (
          <div className="space-y-3">
            {s.submittedEmail && (
              <div role="status" className="flex items-start gap-2 rounded-lg border bg-card p-4">
                <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
                <div className="space-y-1">
                  <LinkMarkdown
                    text={form.fields.completion?.trim() || DEFAULT_COMPLETION}
                    className="space-y-1"
                  />
                  <p className="text-muted-foreground">
                    답장은 {maskEmail(s.submittedEmail)} 로 보내드려요.
                  </p>
                </div>
              </div>
            )}
            <Button type="button" variant="outline" size="sm" onClick={reset}>
              {s.resolved ? '다른 질문하기' : '다른 문의하기'}
            </Button>
          </div>
        )}
        <div ref={endRef} />
      </div>

      <div
        aria-hidden="true"
        style={{
          position: 'absolute',
          left: '-10000px',
          top: 'auto',
          width: 1,
          height: 1,
          overflow: 'hidden',
        }}
      >
        <label>
          웹사이트
          <input
            type="text"
            name="hp_extra"
            tabIndex={-1}
            autoComplete="off"
            value={website}
            onChange={(e) => setWebsite(e.target.value)}
          />
        </label>
      </div>

      {showComposer && (
        <form
          onSubmit={submitDraft}
          className="shrink-0 space-y-2 border-t bg-background px-4 pt-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:pt-5 sm:pb-[calc(1.5rem+env(safe-area-inset-bottom))]"
        >
          {messageMode && (
            <div className="space-y-0.5 text-xs text-muted-foreground">
              <p>개인정보(전화번호 등)는 아직 적지 말아 주세요</p>
              <p>자동 답변을 위해 질문이 AI로 처리돼요</p>
            </div>
          )}
          <div className="flex items-center gap-2">
            <Input
              aria-label="메시지 입력"
              type={messageMode ? 'text' : inputType}
              inputMode={messageMode ? undefined : inputMode}
              autoComplete={ask?.kind === 'email' ? 'email' : ask?.kind === 'name' ? 'name' : 'off'}
              value={draft}
              maxLength={messageMode ? 1000 : undefined}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={messageMode ? '궁금한 점을 적어 주세요' : '답을 입력해 주세요'}
              className="text-base"
            />
            <Button
              type="submit"
              size="icon"
              aria-label="보내기"
              disabled={messageMode ? !canSend(s, draft) : !draft.trim()}
            >
              <SendHorizontal />
            </Button>
          </div>
          {messageMode && (remaining < 300 || overLimit) && (
            <p
              className={cn('text-xs', overLimit ? 'text-destructive' : 'text-muted-foreground')}
              role={overLimit ? 'alert' : undefined}
            >
              남은 글자 {remaining}자
            </p>
          )}
        </form>
      )}
    </div>
  )
}

function Bubble({ role, children }: { role: 'bot' | 'user'; children: React.ReactNode }) {
  return (
    <div className={cn('flex', role === 'user' && 'justify-end')}>
      <div
        className={cn(
          'max-w-[85%] rounded-2xl px-3.5 py-2',
          role === 'user' ? 'bg-primary text-primary-foreground' : 'bg-muted'
        )}
      >
        {children}
      </div>
    </div>
  )
}

function SummaryRow({
  label,
  children,
  onEdit,
}: {
  label: string
  children: React.ReactNode
  onEdit: () => void
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0 flex-1">
        <dt className="text-xs text-muted-foreground">{label}</dt>
        <dd>{children}</dd>
      </div>
      <Button type="button" variant="ghost" size="xs" aria-label={`${label} 수정`} onClick={onEdit}>
        수정
      </Button>
    </div>
  )
}

function ConsentCheck({
  onAgree,
  onBack,
  submitting,
}: {
  onAgree: (agree: boolean) => void
  onBack: () => void
  submitting: boolean
}) {
  const [checked, setChecked] = useState(false)
  return (
    <div className="w-full space-y-3">
      <div className="flex items-center gap-2">
        <Checkbox
          id="chat-consent-check"
          checked={checked}
          onCheckedChange={(v) => setChecked(v === true)}
        />
        <Label htmlFor="chat-consent-check">위 내용에 동의합니다</Label>
      </div>
      <div className="flex gap-2">
        <Button
          type="button"
          className="flex-1"
          disabled={!checked || submitting}
          onClick={() => onAgree(true)}
        >
          {submitting && <Loader2 className="animate-spin" aria-hidden />}
          동의하고 접수하기
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={submitting}
          onClick={() => onAgree(false)}
        >
          동의하지 않아요
        </Button>
      </div>
      <Button type="button" variant="ghost" size="sm" disabled={submitting} onClick={onBack}>
        요약으로 돌아가기
      </Button>
    </div>
  )
}
