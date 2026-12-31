'use client'

// 대화형 문의 화면 — 상태 기계(chat-machine)는 순수, 네트워크 호출은 여기서 한다.
import { useEffect, useReducer, useRef, useState } from 'react'
import { CheckCircle2, Loader2, SendHorizontal, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { InquiryBrandHeader } from '@/components/inquiry/inquiry-brand-header'
import { AttachmentPicker, type PickedFile } from '@/components/inquiry/chat/attachment-picker'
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
import { decodeIdentityClaims, type IdentityClaims } from '@/lib/inquiry/identity-claims'
import type { PublicInquiryForm } from '@/lib/inquiry/public-form'
import { cn } from '@/lib/utils'

const FAQ_TIMEOUT_MS = 10000
const FOLLOWUP_TIMEOUT_MS = 6000
type Identity = { token: string; claims: IdentityClaims }
const sameIdentity = (a: IdentityClaims, b: IdentityClaims) =>
  (['uid', 'name', 'email', 'account', 'accountId'] as const).every((key) => a[key] === b[key]) &&
  Boolean(a.page) === Boolean(b.page)
const DEFAULT_COMPLETION = '문의가 접수되었어요. 확인 후 입력하신 이메일로 답변드릴게요.'
const MEMBER_COMPLETION = '접수되었어요. 확인 후 계정 이메일로 답변드릴게요.'

/** 이메일 일부만 보인다: hong@example.com → h***@example.com */
export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@')
  return `${local.slice(0, 1)}***@${domain}`
}

export function newChatId(): string {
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

async function uploadAttachments(base: string, token: string, files: PickedFile[]) {
  const body = new FormData()
  files.forEach((p) => body.append('files', p.file))
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 30000)
  try {
    const r = await fetch(`${base}/submissions/attachments`, {
      method: 'POST',
      headers: { 'x-inquiry-attach-token': token },
      body,
      signal: ctrl.signal,
    })
    return r.ok
  } catch {
    return false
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
      <InquiryBrandHeader
        as="h2"
        brand={form.brand}
        formName={form.name}
        className="shrink-0 border-b px-4 py-5 sm:py-6"
      />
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
  const draftEdited = useRef(false)
  const [website, setWebsite] = useState('')
  const [bodyDraft, setBodyDraft] = useState<string | null>(null)
  const [picked, setPicked] = useState<PickedFile[]>([])
  const pickedRef = useRef<PickedFile[]>([])
  pickedRef.current = picked
  const [attachFailed, setAttachFailed] = useState(false)
  // 계정이 바뀌거나 사라지면 이전 계정에서 고른 사진을 버린다(다른 계정 문의로 업로드 방지).
  const idKey = s.identity
    ? `${s.identity.claims.uid}|${s.identity.claims.email}|${s.identity.claims.accountId}`
    : ''
  useEffect(() => {
    return () => {
      pickedRef.current.forEach((p) => URL.revokeObjectURL(p.url))
      setPicked([])
    }
  }, [idKey])
  const endRef = useRef<HTMLDivElement>(null)
  const faqSent = useRef('')
  const followupSent = useRef('')
  const intakeSent = useRef('')
  const submitSent = useRef('')
  const base = `/api/inquiry-public/forms/${form.uuid}`
  const identityRef = useRef<Identity | null>(null)
  const deferredIdentity = useRef<Identity | null>(null)
  const submissionInFlight = useRef(false)
  const rejectedTokens = useRef(new Set<string>())
  const identityIds = useRef(new Map<string, number>())
  const refreshWaiter = useRef<{
    oldToken: string
    finish: (identity: Identity | null) => void
    timer: ReturnType<typeof setTimeout>
  } | null>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    const receive = (event: MessageEvent) => {
      if (event.source !== window.parent || event.data?.type !== 'workdeck-inquiry:identify') return
      const token = event.data.token
      if (typeof token !== 'string' || rejectedTokens.current.has(token)) return
      const claims = decodeIdentityClaims(token)
      if (!claims) return
      const identity = { token, claims }
      if (Number.isSafeInteger(event.data.identityId) && event.data.identityId > 0)
        identityIds.current.set(token, event.data.identityId)
      // 서버가 이미 접수 중이면 현재 동의·제출 계정을 고정하고 새 문의에만 반영한다.
      if (submissionInFlight.current) {
        deferredIdentity.current = identity
        return
      }
      deferredIdentity.current = null
      const waiter = refreshWaiter.current
      if (waiter && (token === waiter.oldToken || claims.exp - Date.now() / 1000 <= 60)) return
      identityRef.current = identity
      dispatch({ type: 'identify', ...identity })
      if (waiter) {
        clearTimeout(waiter.timer)
        refreshWaiter.current = null
        waiter.finish(identity)
      }
    }
    window.addEventListener('message', receive)
    // 부모가 즉시 identify 로 답해도 수신기가 먼저 준비되어 있다.
    window.parent.postMessage({ type: 'workdeck-inquiry:ready' }, '*')
    return () => {
      mounted.current = false
      pickedRef.current.forEach((p) => URL.revokeObjectURL(p.url))
      deferredIdentity.current = null
      window.removeEventListener('message', receive)
      const waiter = refreshWaiter.current
      if (waiter) {
        clearTimeout(waiter.timer)
        waiter.finish(null)
      }
      refreshWaiter.current = null
    }
  }, [])

  function notifyIdentityExpired(token?: string) {
    const identityId = token ? identityIds.current.get(token) : undefined
    window.parent.postMessage(
      {
        type: 'workdeck-inquiry:identity-expired',
        ...(identityId === undefined ? {} : { identityId }),
      },
      '*'
    )
  }

  function applyDeferredIdentity(current?: IdentityClaims): boolean {
    const identity = deferredIdentity.current
    deferredIdentity.current = null
    if (!identity || rejectedTokens.current.has(identity.token)) return false
    identityRef.current = identity
    if (current && sameIdentity(current, identity.claims)) {
      // 같은 계정의 갱신 토큰은 조용히 교체하고 원래 실패 처리를 이어간다.
      dispatch({ type: 'identify', ...identity })
      return false
    }
    setDraft('')
    dispatch({
      type: 'submitFail',
      message: '계정이 변경되었어요. 내용을 확인하고 다시 동의해 주세요.',
    })
    dispatch({ type: 'backToSummary' })
    dispatch({ type: 'identify', ...identity })
    return true
  }

  function requestIdentityRefresh(oldToken: string): Promise<Identity | null> {
    return new Promise((finish) => {
      const timer = setTimeout(() => {
        refreshWaiter.current = null
        finish(null)
      }, 5000)
      refreshWaiter.current = { oldToken, finish, timer }
      notifyIdentityExpired(oldToken)
    })
  }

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
    if ((s.step !== 'collect' && s.step !== 'member') || intakeSent.current === s.chatId) return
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

  // 접수 직전의 만료를 확인하고, 갱신 실패 시 연락처와 동의를 다시 받는다.
  useEffect(() => {
    if (!s.submitting || submitSent.current) return
    submitSent.current = s.chatId
    void (async () => {
      let submissionState = s
      const old = s.identity
      if (
        old &&
        (old.claims.exp - Date.now() / 1000 <= 60 || rejectedTokens.current.has(old.token))
      ) {
        const fresh = identityRef.current
        const identity =
          fresh && fresh.token !== old.token && fresh.claims.exp - Date.now() / 1000 > 60
            ? fresh
            : await requestIdentityRefresh(old.token)
        if (!mounted.current) return
        rejectedTokens.current.add(old.token)
        if (!identity) {
          identityRef.current = null
          setDraft('')
          dispatch({ type: 'identityInvalid' })
          return
        }
        if (!sameIdentity(old.claims, identity.claims)) return
        submissionState = { ...s, identity }
      }
      try {
        submissionInFlight.current = true
        const submission = buildSubmission(submissionState, website)
        const r = await postJson(`${base}/submissions`, submission, 15000)
        if (!mounted.current) return
        if (r.ok) {
          const ok = (await r.json().catch(() => null)) as null | {
            attachUpload?: { token: string }
          }
          const files = pickedRef.current
          if (files.length > 0) {
            const up = ok?.attachUpload
              ? await uploadAttachments(base, ok.attachUpload.token, files)
              : false
            if (!mounted.current) return
            setAttachFailed(!up)
          }
          return dispatch({ type: 'submitOk', email: submission.email })
        }
        const data = await r.json().catch(() => ({}))
        if ((r.status === 401 || r.status === 409) && submissionState.identity)
          rejectedTokens.current.add(submissionState.identity.token)
        // 이전 계정의 실패 처리가 보류된 최신 계정을 지우지 않게 먼저 전환한다.
        if (applyDeferredIdentity(submissionState.identity?.claims)) return
        if (r.status === 409 && data.reason === 'IDENTITY_INVALID') {
          if (submissionState.identity) rejectedTokens.current.add(submissionState.identity.token)
          identityRef.current = null
          setDraft('')
          dispatch({ type: 'identityInvalid' })
          return
        }
        if (r.status === 401 && data.reason === 'IDENTITY_REQUIRED') {
          if (submissionState.identity) rejectedTokens.current.add(submissionState.identity.token)
          identityRef.current = null
          dispatch({
            type: 'submitFail',
            message: '로그인 후 다시 접수해 주세요. 계정 확인을 새로 요청했어요.',
          })
          notifyIdentityExpired(submissionState.identity?.token)
          return
        }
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
        if (mounted.current && !applyDeferredIdentity(submissionState.identity?.claims))
          dispatch({ type: 'submitFail', message: '네트워크 연결을 확인한 뒤 다시 시도해 주세요.' })
      } finally {
        submissionInFlight.current = false
      }
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.submitting])

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' })
  }, [s.messages.length, s.step, s.loading, s.followupPending])

  // 재시도 시 같은 key 로 막히지 않게 실패하면 비운다
  useEffect(() => {
    if (!s.submitting) submitSent.current = ''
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
  const identityLabel = s.identity
    ? `${s.identity.claims.name?.trim() || '고객'}${s.identity.claims.email ? `(${s.identity.claims.email})` : ''} 계정으로 문의합니다`
    : ''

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

  const companyPrefill = ask?.kind === 'company' ? s.values.company : null
  useEffect(() => {
    draftEdited.current = false
    setDraft(companyPrefill ?? '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.current?.key])

  useEffect(() => {
    if (companyPrefill !== null && !draftEdited.current) setDraft(companyPrefill)
  }, [companyPrefill])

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
    if (submissionInFlight.current) return
    picked.forEach((p) => URL.revokeObjectURL(p.url))
    setPicked([])
    setAttachFailed(false)
    setDraft('')
    setBodyDraft(null)
    const identity = deferredIdentity.current
    deferredIdentity.current = null
    if (identity && !rejectedTokens.current.has(identity.token)) {
      identityRef.current = identity
      dispatch({ type: 'identify', ...identity })
    }
    dispatch({ type: 'reset', chatId: newChatId() })
  }

  return (
    <div className="mx-auto flex h-dvh w-full max-w-xl flex-col bg-background text-sm text-foreground">
      <InquiryBrandHeader
        brand={form.brand}
        formName={form.name}
        className="shrink-0 border-b px-4 py-5 sm:py-6"
      >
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
      </InquiryBrandHeader>

      {s.identity && (
        <p
          title={identityLabel}
          className="shrink-0 truncate border-b px-4 py-2 text-xs text-muted-foreground"
        >
          {identityLabel}
        </p>
      )}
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
                variant="outline"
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
            {form.attachments && s.identity && (
              <AttachmentPicker
                files={picked}
                onChange={setPicked}
                maxFiles={form.attachments.maxFiles}
                maxBytes={form.attachments.maxBytes}
              />
            )}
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
              <li>
                수집 항목: {form.consentItems.join(', ')}
                {s.identity && (
                  <>
                    , 회원 고유 ID
                    {(s.identity.claims.account || s.identity.claims.accountId) &&
                      ', 작업 공간 정보'}
                    {s.identity.claims.page && ', 시작 화면 주소'}
                  </>
                )}
              </li>
              <li>이용 목적: 문의 답변</li>
              <li>
                보관 기간: 문의 처리 완료일(미처리 시 접수일)부터 {form.retentionMonths}개월 뒤 파기
              </li>
            </ul>
            <p className="text-muted-foreground">
              동의를 거부할 수 있으며, 거부하면 문의를 접수할 수 없어요.
            </p>
            {s.identity && (
              <p className="text-xs text-muted-foreground">
                계정의 이름·이메일이 문의 처리를 위해 함께 전달됩니다
              </p>
            )}
            <ConsentCheck
              key={
                s.identity
                  ? JSON.stringify([
                      s.identity.claims.uid,
                      s.identity.claims.name,
                      s.identity.claims.email,
                      s.identity.claims.account,
                      s.identity.claims.accountId,
                      Boolean(s.identity.claims.page),
                    ])
                  : 'anonymous'
              }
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

        {s.step === 'member' && s.identity && (
          <div className="space-y-3 rounded-lg border bg-card p-4">
            <p className="break-words">
              {s.identity.claims.name?.trim() || '고객'}
              {s.identity.claims.email ? `(${s.identity.claims.email})` : ''} 계정으로 접수돼요
            </p>
            {form.attachments && (
              <AttachmentPicker
                files={picked}
                onChange={setPicked}
                maxFiles={form.attachments.maxFiles}
                maxBytes={form.attachments.maxBytes}
              />
            )}
            {s.submitError && (
              <p role="alert" className="text-xs text-destructive">
                {s.submitError}
              </p>
            )}
            <Button
              type="button"
              className="w-full"
              disabled={s.submitting}
              onClick={() => dispatch({ type: 'memberSubmit' })}
            >
              {s.submitting ? '접수하고 있어요…' : '접수하기'}
            </Button>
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
                    text={
                      form.fields.completion?.trim() ||
                      (form.memberIntake && s.identity ? MEMBER_COMPLETION : DEFAULT_COMPLETION)
                    }
                    className="space-y-1"
                  />
                  <p className="text-muted-foreground">
                    답장은 {maskEmail(s.submittedEmail)} 로 보내드려요.
                  </p>
                  {attachFailed && (
                    <p className="text-sm text-muted-foreground">
                      문의는 접수됐어요. 사진은 올리지 못했어요. 회신 메일에 사진을 첨부해 보내
                      주세요.
                    </p>
                  )}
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
              onChange={(e) => {
                draftEdited.current = true
                setDraft(e.target.value)
              }}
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
