// 문의 대화 화면의 순수 상태 기계 — 네트워크 호출은 컴포넌트가 하고 결과만 이벤트로 넣는다.
import type { IdentityClaims } from '@/lib/inquiry/identity-claims'
import { asGapReason } from '@/lib/inquiry/intake-gap'
import type { PublicInquiryForm } from '@/lib/inquiry/public-form'
import {
  INQUIRY_BODY_MAX,
  INQUIRY_FOLLOWUP_ANSWER_MAX,
  INQUIRY_NAME_MAX,
  type PublicInquirySubmission,
} from '@/lib/validations/inquiry'

export type ChatStep =
  | 'ask'
  | 'answered'
  | 'collect'
  | 'summary'
  | 'consent'
  /** 로그인 회원 접수 카드 — 계정·사진만 확인하고 요약·동의 없이 보낸다 */
  | 'member'
  | 'done'
  | 'declined'

export type ChatMessage = { role: 'bot' | 'user'; text: string; auto?: boolean }
export type FaqTurn = { q: string; a: string; sig: string }

export type Ask = {
  kind: 'followup' | 'question' | 'name' | 'email' | 'company' | 'phone'
  key: string
  label: string
  required: boolean
  /** question 종류일 때만 */
  qtype?: 'short' | 'number' | 'select' | 'checkbox'
  options?: string[]
}

export type ChatState = {
  identity: { token: string; claims: IdentityClaims } | null
  chatId: string
  token: string
  source?: string
  form: PublicInquiryForm
  step: ChatStep
  messages: ChatMessage[]
  categoryKey: string | null
  categoryLabel: string | null
  awaitingQuestion: boolean
  /** 고객이 쓴 FAQ 질문(본문 후보) */
  customerMessages: string[]
  bodyOverride: string | null
  faqTurns: FaqTurn[]
  /** 마지막 FAQ 결과가 접수로 넘어간 사유(answer 면 null) */
  lastIntakeReason: string | null
  loading: boolean
  asks: Ask[]
  cursor: number
  current: Ask | null
  followupPending: boolean
  editing: boolean
  /** 고객이 「문의 남기기」를 눌러 접수로 넘어왔다(AI 답변 실패가 아니다) */
  leftByChoice: boolean
  completedAskKeys: string[]
  inputError: string | null
  followupAnswers: Record<string, string>
  values: {
    name: string
    email: string
    company: string
    phone: string
    answers: Record<string, string | number | boolean>
  }
  submitting: boolean
  submitError: string | null
  resolved: boolean
  submittedEmail: string | null
}

export type FaqResult =
  | { kind: 'answer'; text: string; sig: string }
  | { kind: 'intake'; reason?: string }

export type ChatEvent =
  | { type: 'identify'; token: string; claims: IdentityClaims }
  | { type: 'identityInvalid' }
  | { type: 'chip'; label: string; categoryKey: string | null }
  | { type: 'send'; text: string }
  | { type: 'faqResult'; chatId: string; q: string; result: FaqResult }
  | { type: 'resolved' }
  | { type: 'leave' }
  | { type: 'followupLoaded'; questions: { id: string; question: string }[] }
  | { type: 'input'; value: string }
  | { type: 'skip' }
  | { type: 'edit'; key: string }
  | { type: 'setBody'; text: string }
  | { type: 'toConsent' }
  | { type: 'consent'; agree: boolean }
  | { type: 'reconsider' }
  | { type: 'memberSubmit' }
  | { type: 'submitOk'; email: string }
  | { type: 'submitFail'; message: string; status?: number }
  | { type: 'backToSummary' }
  | { type: 'reset'; chatId: string }

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function initialChatState(
  form: PublicInquiryForm,
  opts: { chatId?: string; token?: string; source?: string } = {}
): ChatState {
  return {
    identity: null,
    chatId: opts.chatId ?? crypto.randomUUID(),
    token: opts.token ?? '',
    source: opts.source,
    form,
    step: 'ask',
    messages: [],
    categoryKey: null,
    categoryLabel: null,
    awaitingQuestion: false,
    customerMessages: [],
    bodyOverride: null,
    faqTurns: [],
    lastIntakeReason: null,
    loading: false,
    asks: [],
    cursor: 0,
    current: null,
    followupPending: false,
    editing: false,
    leftByChoice: false,
    completedAskKeys: [],
    inputError: null,
    followupAnswers: {},
    values: { name: '', email: '', company: '', phone: '', answers: {} },
    submitting: false,
    submitError: null,
    resolved: false,
    submittedEmail: null,
  }
}

// ─── 본문 ──────────────────────────────────────────────────────────────────────

export const joinBody = (parts: string[]) => parts.join('\n\n')
export const bodyText = (s: ChatState) => s.bodyOverride ?? joinBody(s.customerMessages)

/** 다음 메시지에 쓸 수 있는 글자 수(구분자 포함) */
export function remainingChars(s: ChatState): number {
  const used = joinBody(s.customerMessages).length
  return Math.max(0, INQUIRY_BODY_MAX - used - (s.customerMessages.length > 0 ? 2 : 0))
}

export function canSend(s: ChatState, text: string): boolean {
  const t = text.trim()
  return t.length > 0 && t.length <= 1000 && t.length <= remainingChars(s)
}

// ─── 수집 질문 ─────────────────────────────────────────────────────────────────

function baseAsks(form: PublicInquiryForm): Ask[] {
  const { fields } = form
  const asks: Ask[] = fields.questions.map((q) => ({
    kind: 'question',
    key: q.id,
    label: q.label,
    required: q.required,
    qtype: q.type,
    options: q.type === 'select' ? q.options : undefined,
  }))
  asks.push({ kind: 'name', key: 'name', label: '성함을 알려 주세요', required: true })
  if (fields.company.enabled)
    asks.push({
      kind: 'company',
      key: 'company',
      label: fields.company.required
        ? '소속(학교·기관·회사)을 알려 주세요'
        : '소속(학교·기관·회사)을 알려 주세요 (선택)',
      required: fields.company.required,
    })
  asks.push({
    kind: 'email',
    key: 'email',
    label: '답장 받을 이메일을 알려 주세요',
    required: true,
  })
  if (fields.phone.enabled)
    asks.push({
      kind: 'phone',
      key: 'phone',
      label: fields.phone.required
        ? '연락 가능한 전화번호를 알려 주세요'
        : '연락 가능한 전화번호를 알려 주세요 (선택)',
      required: fields.phone.required,
    })
  return asks
}

/** 서비스 안 전용 폼 + 이름·이메일이 확인된 회원 */
function isMember(s: ChatState): boolean {
  const c = s.identity?.claims
  return Boolean(s.form.memberIntake && c?.name?.trim() && c.email?.trim())
}

function identityAsks(s: ChatState): Ask[] {
  // 연락처 필수 폼은 서버가 거절하므로 그것만은 묻는다
  if (isMember(s))
    return baseAsks(s.form).filter(
      (a) => a.kind === 'question' || (a.kind === 'phone' && a.required)
    )
  return baseAsks(s.form).filter(
    (a) => !((a.kind === 'name' || a.kind === 'email') && s.identity?.claims[a.kind]?.trim())
  )
}

function bot(s: ChatState, text: string, auto = false): ChatState {
  return { ...s, messages: [...s.messages, { role: 'bot', text, ...(auto ? { auto } : {}) }] }
}
const user = (s: ChatState, text: string): ChatState => ({
  ...s,
  messages: [...s.messages, { role: 'user', text }],
})

/** 현재 커서의 질문을 말풍선으로 묻는다 */
function prompt(s: ChatState): ChatState {
  const current = s.asks[s.cursor] ?? null
  const next = { ...s, current, inputError: null }
  return current ? bot(next, current.label) : next
}

function startCollect(s: ChatState, notice: string, skipFollowup = false): ChatState {
  // 동의 전 개인정보가 섞인 본문은 보충 질문 AI 로 보내지 않는다
  const pending = !skipFollowup && s.form.requiredInfo.length > 0
  const base: ChatState = {
    // 회원에게는 접수 카드 직전에 한 번만 안내한다(finishCollect)
    ...(isMember(s) ? s : bot(s, `${notice} 답변을 보내 드리려면 몇 가지만 여쭐게요.`)),
    step: 'collect',
    asks: identityAsks(s),
    cursor: 0,
    current: null,
    followupPending: pending,
    editing: false,
    loading: false,
    awaitingQuestion: false,
  }
  return pending ? base : base.asks.length ? prompt(base) : finishCollect(base)
}

function toSummary(s: ChatState): ChatState {
  return bot(
    { ...s, step: 'summary', current: null, editing: false },
    '입력하신 내용을 확인해 주세요'
  )
}

/** 더 물을 것이 없을 때 — 회원은 접수 카드, 그 밖에는 요약 확인 */
function finishCollect(s: ChatState): ChatState {
  if (!isMember(s)) return toSummary(s)
  return bot(
    { ...s, step: 'member', current: null, editing: false, submitError: null },
    s.leftByChoice
      ? '아래 계정으로 접수할게요'
      : '바로 답변드리기 어려운 내용이에요. 아래 계정으로 접수할게요'
  )
}

const askKey = (ask: Ask) => `${ask.kind}:${ask.key}`

function advance(s: ChatState): ChatState {
  const completedAskKeys = s.current
    ? [...new Set([...s.completedAskKeys, askKey(s.current)])]
    : s.completedAskKeys
  const next = { ...s, completedAskKeys }
  const cursor = s.asks.findIndex((ask) => !completedAskKeys.includes(askKey(ask)))
  return cursor < 0 ? finishCollect(next) : prompt({ ...next, cursor })
}

type Parsed = { ok: true; display: string } | { ok: false; error: string }

function validate(ask: Ask, raw: string): Parsed {
  const v = raw.trim()
  if (!v) return { ok: false, error: '내용을 입력해 주세요' }
  switch (ask.kind) {
    case 'name':
      return v.length <= INQUIRY_NAME_MAX
        ? { ok: true, display: v }
        : { ok: false, error: `${INQUIRY_NAME_MAX}자 이하로 입력해 주세요` }
    case 'email':
      return EMAIL_RE.test(v) && v.length <= 254
        ? { ok: true, display: v }
        : { ok: false, error: '이메일 형식을 확인해 주세요' }
    case 'company':
      return v.length <= 100
        ? { ok: true, display: v }
        : { ok: false, error: '100자 이하로 입력해 주세요' }
    case 'phone':
      return v.length <= 50
        ? { ok: true, display: v }
        : { ok: false, error: '50자 이하로 입력해 주세요' }
    case 'followup':
      return v.length <= INQUIRY_FOLLOWUP_ANSWER_MAX
        ? { ok: true, display: v }
        : { ok: false, error: `${INQUIRY_FOLLOWUP_ANSWER_MAX}자 이하로 입력해 주세요` }
    case 'question':
      if (ask.qtype === 'number')
        return Number.isFinite(Number(v))
          ? { ok: true, display: v }
          : { ok: false, error: '숫자로 입력해 주세요' }
      if (ask.qtype === 'select')
        return ask.options?.includes(v)
          ? { ok: true, display: v }
          : { ok: false, error: '목록에서 골라 주세요' }
      if (ask.qtype === 'checkbox')
        return v === '예' || (v === '아니요' && !ask.required)
          ? { ok: true, display: v }
          : { ok: false, error: '「예」를 골라야 접수할 수 있어요' }
      return v.length <= 500
        ? { ok: true, display: v }
        : { ok: false, error: '500자 이하로 입력해 주세요' }
  }
}

function store(s: ChatState, ask: Ask, v: string): ChatState {
  const values = { ...s.values, answers: { ...s.values.answers } }
  if (ask.kind === 'followup')
    return { ...s, followupAnswers: { ...s.followupAnswers, [ask.key]: v } }
  if (ask.kind === 'question') {
    if (ask.qtype === 'number') values.answers[ask.key] = Number(v)
    else if (ask.qtype === 'checkbox') {
      if (v === '예') values.answers[ask.key] = true
      else delete values.answers[ask.key]
    } else values.answers[ask.key] = v
    return { ...s, values }
  }
  values[ask.kind] = v
  return { ...s, values }
}

function clear(s: ChatState, ask: Ask): ChatState {
  if (ask.kind === 'followup') {
    const rest = { ...s.followupAnswers }
    delete rest[ask.key]
    return { ...s, followupAnswers: rest }
  }
  if (ask.kind === 'question') {
    const rest = { ...s.values.answers }
    delete rest[ask.key]
    return { ...s, values: { ...s.values, answers: rest } }
  }
  return { ...s, values: { ...s.values, [ask.kind]: '' } }
}

const INTAKE_NOTICE =
  '바로 답변드리기 어려운 내용이에요. 정확한 안내를 위해 문의 내용을 접수해 드릴게요.'
const PII_NOTICE = '개인정보는 접수 단계에서 받을게요. 문의로 접수해 드릴게요.'

// ─── reducer ───────────────────────────────────────────────────────────────────

export function chatReducer(s: ChatState, e: ChatEvent): ChatState {
  switch (e.type) {
    case 'identify': {
      const previous = s.identity?.claims
      const changed =
        !previous ||
        ['uid', 'name', 'email', 'account', 'accountId'].some(
          (key) => previous[key as keyof IdentityClaims] !== e.claims[key as keyof IdentityClaims]
        ) ||
        Boolean(previous.page) !== Boolean(e.claims.page)
      let next: ChatState = {
        ...s,
        identity: { token: e.token, claims: e.claims },
        values: {
          ...s.values,
          company: s.completedAskKeys.includes('company:company')
            ? s.values.company
            : e.claims.account || '',
        },
      }
      if (s.step === 'collect') {
        if (previous && changed) {
          next.values = { ...next.values, name: '', email: '' }
          next.completedAskKeys = s.completedAskKeys.filter(
            (key) => key !== 'name:name' && key !== 'email:email'
          )
        }
        next.asks = [...s.asks.filter((a) => a.kind === 'followup'), ...identityAsks(next)]
        // 비동기 보충 질문이 도착하기 전에는 collect 단계를 유지한다.
        if (s.followupPending) return { ...next, current: null }
        const cursor = next.asks.findIndex(
          (ask) =>
            !next.completedAskKeys.includes(askKey(ask)) ||
            (s.editing && s.current && askKey(ask) === askKey(s.current))
        )
        return cursor < 0 ? finishCollect(next) : prompt({ ...next, cursor })
      }
      if (changed && s.step === 'member' && isMember(next))
        return {
          ...next,
          submitting: false,
          submitError: '계정이 변경되었어요. 계정을 확인한 뒤 접수해 주세요.',
        }
      if (changed && ['summary', 'consent', 'declined', 'member'].includes(s.step)) {
        next = {
          ...next,
          step: 'summary',
          submitting: false,
          values: { ...next.values, name: '', email: '' },
          completedAskKeys: s.completedAskKeys.filter(
            (key) => key !== 'name:name' && key !== 'email:email'
          ),
        }
        const contacts = identityAsks(next).filter((a) => a.kind === 'name' || a.kind === 'email')
        next.asks = [...contacts, ...s.asks.filter((a) => a.kind !== 'name' && a.kind !== 'email')]
        if (contacts.length) return prompt({ ...next, step: 'collect', cursor: 0 })
      }
      return next
    }
    case 'identityInvalid': {
      const next = {
        ...s,
        identity: null,
        submitting: false,
        step: 'collect' as const,
        values: {
          ...s.values,
          name: '',
          email: '',
          company: s.completedAskKeys.includes('company:company') ? s.values.company : '',
        },
        asks: baseAsks(s.form).filter((a) => a.kind === 'name' || a.kind === 'email'),
        cursor: 0,
        editing: false,
        completedAskKeys: s.completedAskKeys.filter(
          (key) => key !== 'name:name' && key !== 'email:email'
        ),
        inputError: null,
        submitError: null,
        followupPending: false,
      }
      // 기존 추가 질문·답변은 보존하고 연락처 두 질문만 다시 연다.
      // 바로 접수 폼은 소속·연락처를 뺐으므로 일반 흐름의 질문 목록을 되살린다.
      const rest = s.form.memberIntake
        ? [...s.asks.filter((a) => a.kind === 'followup'), ...baseAsks(s.form)]
        : s.asks
      next.asks = [...next.asks, ...rest.filter((a) => a.kind !== 'name' && a.kind !== 'email')]
      return prompt(next)
    }
    case 'chip': {
      if (s.step !== 'ask' || s.customerMessages.length > 0) return s
      return bot(
        user(
          { ...s, categoryKey: e.categoryKey, categoryLabel: e.label, awaitingQuestion: true },
          e.label
        ),
        '어떤 점이 궁금하세요?'
      )
    }
    case 'send': {
      if ((s.step !== 'ask' && s.step !== 'answered') || s.loading || !canSend(s, e.text)) return s
      const t = e.text.trim()
      return user(
        { ...s, customerMessages: [...s.customerMessages, t], loading: true, bodyOverride: null },
        t
      )
    }
    case 'faqResult': {
      if (!s.loading || e.chatId !== s.chatId) return s
      if (e.result.kind === 'answer') {
        const turn = { q: e.q, a: e.result.text, sig: e.result.sig }
        return bot(
          {
            ...s,
            loading: false,
            awaitingQuestion: false,
            step: 'answered',
            faqTurns: [...s.faqTurns, turn].slice(-3),
            lastIntakeReason: null,
          },
          e.result.text,
          true
        )
      }
      return startCollect(
        { ...s, loading: false, lastIntakeReason: e.result.reason ?? null },
        e.result.reason === 'pii' ? PII_NOTICE : INTAKE_NOTICE,
        e.result.reason === 'pii'
      )
    }
    case 'resolved':
      if (s.step !== 'answered') return s
      return bot({ ...s, step: 'done', resolved: true }, '도움이 되어 다행이에요')
    case 'leave':
      if (s.step !== 'answered' || s.customerMessages.length === 0) return s
      return startCollect({ ...s, leftByChoice: true }, '문의로 접수해 드릴게요.')
    case 'followupLoaded': {
      if (!s.followupPending) return s
      const fq: Ask[] = e.questions.slice(0, 3).map((q) => ({
        kind: 'followup',
        key: q.id,
        label: q.question,
        required: false,
      }))
      const next = { ...s, followupPending: false, asks: [...fq, ...s.asks], cursor: 0 }
      return next.asks.length ? prompt(next) : finishCollect(next)
    }
    case 'input': {
      if (s.step !== 'collect' || !s.current) return s
      const r = validate(s.current, e.value)
      if (!r.ok) return { ...s, inputError: r.error }
      return advance(store(user(s, r.display), s.current, r.display))
    }
    case 'skip': {
      if (s.step !== 'collect' || !s.current || s.current.required) return s
      return advance(clear(user(s, '건너뛰기'), s.current))
    }
    case 'edit': {
      if (s.step !== 'summary') return s
      const cursor = s.asks.findIndex((a) => a.key === e.key)
      if (cursor < 0) return s
      return prompt({ ...s, step: 'collect', editing: true, cursor })
    }
    case 'setBody': {
      const t = e.text.trim()
      if (s.step !== 'summary' || !t || t.length > INQUIRY_BODY_MAX) return s
      return { ...s, bodyOverride: t }
    }
    case 'toConsent':
      return s.step === 'summary' ? { ...s, step: 'consent', submitError: null } : s
    case 'consent': {
      if (s.step !== 'consent' || s.submitting) return s
      if (!e.agree) return bot({ ...s, step: 'declined' }, '동의하지 않으면 접수할 수 없어요')
      return { ...s, submitting: true, submitError: null }
    }
    case 'reconsider':
      return s.step === 'declined' ? { ...s, step: 'consent' } : s
    case 'memberSubmit':
      return s.step === 'member' && !s.submitting
        ? { ...s, submitting: true, submitError: null }
        : s
    case 'submitOk':
      return bot(
        { ...s, step: 'done', submitting: false, submittedEmail: e.email },
        '문의가 접수됐어요'
      )
    case 'submitFail':
      // 회원 카드에서 400 = 서버가 바로 접수를 받지 않는다(설정 롤백·폼 변경) → 일반 흐름(요약·동의)
      if (e.status === 400 && s.step === 'member') {
        const next: ChatState = {
          ...s,
          form: { ...s.form, memberIntake: false },
          step: 'summary',
          submitting: false,
          submitError: e.message,
        }
        next.asks = [...s.asks.filter((a) => a.kind === 'followup'), ...identityAsks(next)]
        return next
      }
      // 400 은 입력을 고쳐야 하므로 요약으로 돌려보낸다(입력값 유지)
      return {
        ...s,
        submitting: false,
        submitError: e.message,
        ...(e.status === 400 ? { step: 'summary' as const } : {}),
      }
    case 'backToSummary':
      return s.step === 'consent' && !s.submitting ? { ...s, step: 'summary' } : s
    case 'reset': {
      const next = initialChatState(s.form, { chatId: e.chatId, token: s.token, source: s.source })
      return {
        ...next,
        identity: s.identity,
        values: { ...next.values, company: s.identity?.claims.account || '' },
      }
    }
  }
}

// ─── 접수 body ─────────────────────────────────────────────────────────────────

export function buildSubmission(
  s: ChatState,
  website = ''
): PublicInquirySubmission & {
  chat: { chatId: string; faqTurns: FaqTurn[]; intakeReason?: string }
} {
  const followup = s.asks
    .filter((a) => a.kind === 'followup' && s.followupAnswers[a.key])
    .map((a) => ({ id: a.key, answer: s.followupAnswers[a.key]! }))
  const { fields } = s.form
  // 회원 접수 카드는 동의를 받지 않고, 소속은 작업 공간 이름이다
  const direct = s.step === 'member'
  const company = direct ? s.identity?.claims.account : s.values.company
  return {
    name: s.identity?.claims.name?.trim() || s.values.name,
    email: s.identity?.claims.email?.trim() || s.values.email,
    ...(s.identity ? { identity: s.identity.token } : {}),
    body: bodyText(s),
    ...(fields.phone.enabled && s.values.phone ? { phone: s.values.phone } : {}),
    ...(fields.company.enabled && company ? { company } : {}),
    ...(Object.keys(s.values.answers).length > 0 ? { answers: s.values.answers } : {}),
    ...(followup.length > 0 ? { followup } : {}),
    ...(s.categoryKey ? { categoryKey: s.categoryKey } : {}),
    ...(s.source ? { source: s.source } : {}),
    ...(direct ? {} : { consent: true as const }),
    chat: {
      chatId: s.chatId,
      faqTurns: s.faqTurns.slice(-3),
      ...(asGapReason(s.lastIntakeReason) ? { intakeReason: s.lastIntakeReason! } : {}),
    },
    website,
    token: s.token,
  }
}
