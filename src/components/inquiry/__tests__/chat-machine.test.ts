import {
  buildSubmission,
  canSend,
  chatReducer,
  initialChatState,
  remainingChars,
  type ChatState,
} from '../chat/chat-machine'
import type { PublicInquiryForm } from '@/lib/inquiry/public-form'

const CID = '11111111-1111-4111-8111-111111111111'

function makeForm(over: Partial<PublicInquiryForm> = {}): PublicInquiryForm {
  return {
    uuid: 'f1',
    name: '문의',
    brand: null,
    fields: {
      phone: { enabled: true, required: false },
      company: { enabled: false, required: false },
      questions: [],
    },
    hasPublicFaq: true,
    retentionMonths: 12,
    chat: {
      enabled: true,
      greeting: '안녕하세요',
      chips: [{ label: '협업 문의', categoryKey: 'collab' }],
      fallbackContact: '메일: a@b.com',
    },
    requiredInfo: [],
    attachments: null,
    consentItems: ['이름', '이메일'],
    ...over,
  }
}

const init = (over: Partial<PublicInquiryForm> = {}) =>
  initialChatState(makeForm(over), { chatId: CID, token: 'tok' })

function run(s: ChatState, ...events: Parameters<typeof chatReducer>[1][]) {
  return events.reduce(chatReducer, s)
}

const intake = (s: ChatState, q = '단가 알려주세요') =>
  run(
    s,
    { type: 'send', text: q },
    { type: 'faqResult', chatId: CID, q, result: { kind: 'intake', reason: 'promise' } }
  )

/** collect 까지 진행 후 필수 입력을 모두 채워 summary 로 */
function toSummary(s0: ChatState) {
  let s = intake(s0)
  s = chatReducer(s, { type: 'followupLoaded', questions: [] })
  s = chatReducer(s, { type: 'input', value: '홍길동' })
  s = chatReducer(s, { type: 'input', value: 'hong@x.com' })
  s = chatReducer(s, { type: 'skip' }) // 연락처
  return s
}

it('칩 클릭 → categoryKey·되묻기, 질문 전에는 summary 로 못 감', () => {
  let s = run(init(), { type: 'chip', label: '협업 문의', categoryKey: 'collab' })
  expect(s.categoryKey).toBe('collab')
  expect(s.messages.at(-1)).toMatchObject({ role: 'bot', text: '어떤 점이 궁금하세요?' })
  expect(s.customerMessages).toEqual([])
  s = chatReducer(s, { type: 'leave' })
  expect(s.step).toBe('ask')
})

it('answer 응답 → answered 단계, 턴 저장(trim 된 q·sig)', () => {
  const s = run(
    init(),
    { type: 'send', text: '  납기 알려주세요 ' },
    {
      type: 'faqResult',
      chatId: CID,
      q: '납기 알려주세요',
      result: { kind: 'answer', text: '2주예요', sig: 's1' },
    }
  )
  expect(s.step).toBe('answered')
  expect(s.faqTurns).toEqual([{ q: '납기 알려주세요', a: '2주예요', sig: 's1' }])
  expect(s.messages.at(-1)).toMatchObject({ role: 'bot', text: '2주예요', auto: true })
})

it('intake 응답 → 대기 없이 collect(필요 정보 없으면 바로 이름 질문)', () => {
  const s = chatReducer(intake(init()), { type: 'followupLoaded', questions: [] })
  expect(s.step).toBe('collect')
  expect(s.followupPending).toBe(false)
  expect(s.current?.kind).toBe('name')
})

it('requiredInfo 가 있으면 followup 대기 후 보충 질문이 이름보다 먼저', () => {
  let s = intake(init({ requiredInfo: [{ id: 'ri1', publicQuestion: '수량은?' }] }))
  expect(s.followupPending).toBe(true)
  s = chatReducer(s, { type: 'followupLoaded', questions: [{ id: 'ri1', question: '수량은?' }] })
  expect(s.current).toMatchObject({ kind: 'followup', key: 'ri1' })
  s = chatReducer(s, { type: 'input', value: '500개' })
  expect(s.current?.kind).toBe('name')
  expect(s.followupAnswers).toEqual({ ri1: '500개' })
})

it('[해결됐어요] → done(resolved), submission 없음', () => {
  const s = run(
    init(),
    { type: 'send', text: '질문' },
    { type: 'faqResult', chatId: CID, q: '질문', result: { kind: 'answer', text: '답', sig: 's' } },
    { type: 'resolved' }
  )
  expect(s.step).toBe('done')
  expect(s.resolved).toBe(true)
  expect(s.submitting).toBe(false)
})

it('이메일 형식이 틀리면 같은 질문 유지', () => {
  let s = chatReducer(intake(init()), { type: 'followupLoaded', questions: [] })
  s = chatReducer(s, { type: 'input', value: '홍길동' })
  s = chatReducer(s, { type: 'input', value: 'not-an-email' })
  expect(s.current?.kind).toBe('email')
  expect(s.inputError).toBeTruthy()
})

it('연락처: 선택이면 건너뛰기 허용, 필수면 불가', () => {
  const optional = toSummary(init())
  expect(optional.step).toBe('summary')
  const req = init({
    fields: {
      phone: { enabled: true, required: true },
      company: { enabled: false, required: false },
      questions: [],
    },
  })
  let s = intake(req)
  s = run(
    s,
    { type: 'followupLoaded', questions: [] },
    { type: 'input', value: '홍' },
    {
      type: 'input',
      value: 'a@b.com',
    }
  )
  expect(s.current?.kind).toBe('phone')
  s = chatReducer(s, { type: 'skip' })
  expect(s.current?.kind).toBe('phone')
  expect(s.step).toBe('collect')
})

it('summary 에서 이메일 수정 → 그 질문으로 갔다가 summary 복귀', () => {
  let s = toSummary(init())
  s = chatReducer(s, { type: 'edit', key: 'email' })
  expect(s.step).toBe('collect')
  expect(s.current?.kind).toBe('email')
  s = chatReducer(s, { type: 'input', value: 'new@x.com' })
  expect(s.step).toBe('summary')
  expect(s.values.email).toBe('new@x.com')
})

it('미동의 → declined', () => {
  let s = toSummary(init())
  s = run(s, { type: 'toConsent' }, { type: 'consent', agree: false })
  expect(s.step).toBe('declined')
  expect(s.submitting).toBe(false)
})

it('buildSubmission: 고객 메시지 전체, faqTurns 최대 3, chatId, consent', () => {
  let s = init()
  s = run(s, { type: 'chip', label: '협업 문의', categoryKey: 'collab' })
  for (let i = 1; i <= 4; i++) {
    s = run(
      s,
      { type: 'send', text: `질문${i}` },
      {
        type: 'faqResult',
        chatId: CID,
        q: `질문${i}`,
        result: { kind: 'answer', text: `답${i}`, sig: `s${i}` },
      }
    )
  }
  s = run(s, { type: 'leave' }, { type: 'followupLoaded', questions: [] })
  s = run(
    s,
    { type: 'input', value: '홍길동' },
    { type: 'input', value: 'Hong@X.com' },
    { type: 'skip' }
  )
  s = run(s, { type: 'toConsent' }, { type: 'consent', agree: true })
  expect(s.submitting).toBe(true)
  const sub = buildSubmission(s)
  expect(sub.body).toBe('질문1\n\n질문2\n\n질문3\n\n질문4')
  expect(sub.chat).toMatchObject({ chatId: CID })
  expect(sub.chat.faqTurns).toHaveLength(3)
  expect(sub.chat.faqTurns[0]).toEqual({ q: '질문2', a: '답2', sig: 's2' })
  expect(sub).toMatchObject({
    consent: true,
    categoryKey: 'collab',
    name: '홍길동',
    email: 'Hong@X.com',
    website: '',
    token: 'tok',
  })
})

it('누적 4990자에서 20자 입력 → 전송 불가, 남은 글자 표시', () => {
  const s = { ...init(), customerMessages: ['a'.repeat(4990)] }
  expect(remainingChars(s)).toBe(10 - 2) // 구분자 \n\n 고려한 다음 메시지 가용 글자
  expect(canSend(s, 'b'.repeat(20))).toBe(false)
  const blocked = chatReducer(s, { type: 'send', text: 'b'.repeat(20) })
  expect(blocked.customerMessages).toHaveLength(1)
  expect(canSend(s, 'b'.repeat(8))).toBe(true)
})

it('intake reason pii → 보충 질문(followup) 건너뜀', () => {
  const f = { requiredInfo: [{ id: 'ri1', publicQuestion: '수량은?' }] }
  const s = run(
    init(f),
    { type: 'send', text: '010-1234-5678 로 연락 주세요' },
    { type: 'faqResult', chatId: CID, q: 'x', result: { kind: 'intake', reason: 'pii' } }
  )
  expect(s.followupPending).toBe(false)
  expect(s.current?.kind).toBe('name')
})

it('다른 chatId 의 늦은 faqResult 는 무시', () => {
  const s0 = run(init(), { type: 'send', text: '질문' })
  const s = chatReducer(s0, {
    type: 'faqResult',
    chatId: 'other',
    q: '질문',
    result: { kind: 'answer', text: '답', sig: 's' },
  })
  expect(s).toBe(s0)
})

it('접수 400 → 요약으로 복귀(입력 유지)·오류 표시, 동의 카드에서 요약으로 돌아가기', () => {
  let s = run(toSummary(init()), { type: 'toConsent' })
  expect(chatReducer(s, { type: 'backToSummary' }).step).toBe('summary')
  s = chatReducer(s, { type: 'consent', agree: true })
  s = chatReducer(s, { type: 'submitFail', message: '입력값을 확인해 주세요', status: 400 })
  expect(s.step).toBe('summary')
  expect(s.submitError).toBe('입력값을 확인해 주세요')
  expect(s.values.email).toBe('hong@x.com')
  const s500 = chatReducer(
    chatReducer(run(toSummary(init()), { type: 'toConsent' }), { type: 'consent', agree: true }),
    { type: 'submitFail', message: 'x', status: 500 }
  )
  expect(s500.step).toBe('consent')
})

describe('intakeReason 전달', () => {
  const submitAfter = (...results: { q: string; result: object }[]) => {
    let s = init()
    for (const { q, result } of results) {
      s = run(
        s,
        { type: 'send', text: q },
        { type: 'faqResult', chatId: CID, q, result: result as never }
      )
    }
    if (s.step === 'answered') s = run(s, { type: 'leave' })
    s = run(s, { type: 'followupLoaded', questions: [] })
    s = run(
      s,
      { type: 'input', value: '홍길동' },
      { type: 'input', value: 'Hong@X.com' },
      { type: 'skip' }
    )
    s = run(s, { type: 'toConsent' }, { type: 'consent', agree: true })
    return buildSubmission(s)
  }
  const ans = { kind: 'answer', text: '답', sig: 's' }

  it.each(['unknown', 'low_confidence', 'unavailable'])(
    '%s 는 chat.intakeReason 으로 보낸다',
    (r) => {
      const sub = submitAfter({ q: '질문', result: { kind: 'intake', reason: r } })
      expect(sub.chat.intakeReason).toBe(r)
    }
  )

  it.each(['pii', 'promise', 'policy'])('%s 는 보내지 않는다', (r) => {
    const sub = submitAfter({ q: '질문', result: { kind: 'intake', reason: r } })
    expect(sub.chat.intakeReason).toBeUndefined()
  })

  it('이전 intake 뒤 answer 로 이어지면 사유를 비운다', () => {
    const s = run(
      init(),
      { type: 'send', text: '질문1' },
      { type: 'faqResult', chatId: CID, q: '질문1', result: { kind: 'intake', reason: 'unknown' } }
    )
    expect(s.lastIntakeReason).toBe('unknown')
    const back = { ...s, loading: true }
    const after = chatReducer(back, {
      type: 'faqResult',
      chatId: CID,
      q: '질문2',
      result: ans as never,
    })
    expect(after.lastIntakeReason).toBeNull()
  })

  it('answer 를 받은 뒤 다시 물어 intake 로 넘어가면 마지막 사유를 보낸다', () => {
    const sub = submitAfter(
      { q: '질문1', result: ans },
      { q: '질문2', result: { kind: 'intake', reason: 'low_confidence' } }
    )
    expect(sub.chat.intakeReason).toBe('low_confidence')
  })
})

it('추가 질문 뒤 회신 목적을 밝히고 선택 소속을 이메일보다 먼저 묻는다', () => {
  let s = intake(
    init({
      fields: {
        phone: { enabled: false, required: false },
        company: { enabled: true, required: false },
        questions: [],
      },
      requiredInfo: [{ id: 'ri1', publicQuestion: '수량은?' }],
    })
  )
  s = run(
    s,
    { type: 'followupLoaded', questions: [{ id: 'ri1', question: '수량은?' }] },
    { type: 'input', value: '500개' }
  )
  expect(s.current?.kind).toBe('name')
  expect(s.messages.filter((m) => m.text.includes('답변을 보내 드리려면'))).toHaveLength(1)
  expect(s.messages.at(-1)?.text).toBe('성함을 알려 주세요')
  s = chatReducer(s, { type: 'input', value: '홍길동' })
  expect(s.current).toMatchObject({
    kind: 'company',
    required: false,
    label: '소속(학교·기관·회사)을 알려 주세요 (선택)',
  })
  s = chatReducer(s, { type: 'skip' })
  expect(s.current?.kind).toBe('email')
  s = chatReducer(s, { type: 'input', value: 'hong@x.com' })
  expect(buildSubmission(s).company).toBeUndefined()
})

it.each(['unknown', 'pii', 'leave'])(
  '%s 접수 안내와 회신 목적을 한 말풍선으로 표시한다',
  (path) => {
    let s = run(init(), { type: 'send', text: '상담 문의' })
    s = chatReducer(s, {
      type: 'faqResult',
      chatId: CID,
      q: '상담 문의',
      result:
        path === 'leave'
          ? { kind: 'answer', text: '답변', sig: 'sig' }
          : { kind: 'intake', reason: path },
    })
    if (path === 'leave') s = chatReducer(s, { type: 'leave' })
    const notices = s.messages.filter(
      (m) =>
        m.role === 'bot' &&
        (m.text.includes('접수해 드릴게요') || m.text.includes('답변을 보내 드리려면'))
    )
    expect(notices).toHaveLength(1)
    const notice =
      path === 'pii'
        ? '개인정보는 접수 단계에서 받을게요. 문의로 접수해 드릴게요.'
        : path === 'leave'
          ? '문의로 접수해 드릴게요.'
          : '바로 답변드리기 어려운 내용이에요. 정확한 안내를 위해 문의 내용을 접수해 드릴게요.'
    expect(notices[0].text).toBe(`${notice} 답변을 보내 드리려면 몇 가지만 여쭐게요.`)
    expect(s.current?.kind).toBe('name')
  }
)

const claims = {
  v: 1 as const,
  uid: 'u1',
  name: '계정 이름',
  email: 'account@example.com',
  account: '기존 회사',
  iat: 1,
  exp: 3600,
}
it('identity는 제공한 연락처 질문만 숨기고 소속을 편집 가능하게 채운다', () => {
  const identified = chatReducer(
    init({
      fields: {
        phone: { enabled: false, required: false },
        company: { enabled: true, required: false },
        questions: [],
      },
    }),
    { type: 'identify', token: 'signed', claims }
  )
  let s = intake(identified)
  expect(s.asks.map((a) => a.kind)).toEqual(['company'])
  expect(s.values.company).toBe('기존 회사')
  s = chatReducer(s, { type: 'input', value: '바꾼 회사' })
  expect(buildSubmission(s)).toMatchObject({
    identity: 'signed',
    name: claims.name,
    email: claims.email,
    company: '바꾼 회사',
  })
})
it('빈 이름이나 누락된 email은 직접 묻는다', () => {
  const s = intake(
    chatReducer(init(), {
      type: 'identify',
      token: 'signed',
      claims: { ...claims, name: '  ', email: undefined },
    })
  )
  expect(s.asks.map((a) => a.kind)).toEqual(['name', 'email', 'phone'])
})
it('identity 무효화는 빈 연락처를 다시 묻고 본문·다른 입력을 보존한다', () => {
  let s = intake(chatReducer(init(), { type: 'identify', token: 'signed', claims }))
  s = chatReducer(s, { type: 'skip' })
  s = chatReducer(s, { type: 'identityInvalid' })
  expect(s.identity).toBeNull()
  expect(s.current?.kind).toBe('name')
  expect(s.values.name).toBe('')
  expect(s.values.email).toBe('')
  expect(buildSubmission(s).body).toBe('단가 알려주세요')
  expect(buildSubmission(s).identity).toBeUndefined()
})
it('일반 연락처로 동의한 뒤 첫 identify가 오면 새 계정에 재동의한다', () => {
  const consent = run(toSummary(init()), { type: 'toConsent' }, { type: 'consent', agree: true })
  const s = chatReducer(consent, { type: 'identify', token: 'signed', claims })
  expect(s.step).toBe('summary')
  expect(s.submitting).toBe(false)
  expect(s.asks.some((a) => a.kind === 'name' || a.kind === 'email')).toBe(false)
})
it('새 문의도 현재 계정 소속을 채운다', () => {
  const identified = chatReducer(init(), { type: 'identify', token: 'signed', claims })
  const s = chatReducer(identified, { type: 'reset', chatId: 'new-chat' })
  expect(s.values.company).toBe('기존 회사')
})
it('phone 수집 중 새 계정에 연락처가 없으면 이름·이메일부터 다시 묻는다', () => {
  let s = intake(chatReducer(init(), { type: 'identify', token: 'first', claims }))
  expect(s.current?.kind).toBe('phone')
  s = chatReducer(s, {
    type: 'identify',
    token: 'second',
    claims: { ...claims, uid: 'u2', name: '', email: undefined },
  })
  expect(s.current?.kind).toBe('name')
  s = chatReducer(s, { type: 'input', value: '새 이름' })
  expect(s.current?.kind).toBe('email')
  s = chatReducer(s, { type: 'input', value: 'new@example.com' })
  expect(s.current?.kind).toBe('phone')
  s = chatReducer(s, { type: 'skip' })
  expect(s.step).toBe('summary')
  expect(buildSubmission(s)).toMatchObject({ name: '새 이름', email: 'new@example.com' })
})
it('email 질문이 identify로 사라져도 남은 필수 phone을 건너뛰지 않는다', () => {
  let s = intake(
    init({
      fields: {
        phone: { enabled: true, required: true },
        company: { enabled: false, required: false },
        questions: [],
      },
    })
  )
  s = chatReducer(s, { type: 'input', value: '직접 이름' })
  expect(s.current?.kind).toBe('email')
  s = chatReducer(s, { type: 'identify', token: 'signed', claims })
  expect(s.step).toBe('collect')
  expect(s.current?.kind).toBe('phone')
  s = chatReducer(s, { type: 'input', value: '010-1234-5678' })
  expect(s.step).toBe('summary')
  expect(buildSubmission(s).phone).toBe('010-1234-5678')
})
it('followup 대기 중 identify로 기본 질문이 없어져도 보충 질문을 수집한다', () => {
  let s = intake(
    init({
      fields: {
        phone: { enabled: false, required: false },
        company: { enabled: false, required: false },
        questions: [],
      },
      requiredInfo: [{ id: 'ri1', publicQuestion: '수량은?' }],
    })
  )
  expect(s.followupPending).toBe(true)
  s = chatReducer(s, { type: 'identify', token: 'signed', claims })
  expect(s.step).toBe('collect')
  expect(s.current).toBeNull()
  s = chatReducer(s, { type: 'followupLoaded', questions: [{ id: 'ri1', question: '수량은?' }] })
  expect(s.step).toBe('collect')
  expect(s.current?.key).toBe('ri1')
  s = chatReducer(s, { type: 'input', value: '500개' })
  expect(s.step).toBe('summary')
  expect(buildSubmission(s).followup).toEqual([{ id: 'ri1', answer: '500개' }])
})
it('identify 뒤에도 완료한 followup·건너뛴 소속을 반복하지 않고 편집은 요약으로 돌아온다', () => {
  let s = intake(
    init({
      fields: {
        phone: { enabled: true, required: false },
        company: { enabled: true, required: false },
        questions: [],
      },
      requiredInfo: [{ id: 'ri1', publicQuestion: '수량은?' }],
    })
  )
  s = run(
    s,
    { type: 'followupLoaded', questions: [{ id: 'ri1', question: '수량은?' }] },
    { type: 'input', value: '500개' },
    { type: 'input', value: '직접 이름' },
    { type: 'skip' }
  )
  expect(s.current?.kind).toBe('email')
  s = chatReducer(s, { type: 'identify', token: 'signed', claims })
  expect(s.current?.kind).toBe('phone')
  s = chatReducer(s, { type: 'skip' })
  expect(s.step).toBe('summary')
  expect(buildSubmission(s).followup).toEqual([{ id: 'ri1', answer: '500개' }])
  expect(s.values.company).toBe('')
  expect(buildSubmission(s).company).toBeUndefined()
  s = chatReducer(s, { type: 'edit', key: 'company' })
  s = chatReducer(s, { type: 'identify', token: 'fresh', claims: { ...claims, exp: 4000 } })
  expect(s.current?.kind).toBe('company')
  expect(s.editing).toBe(true)
  s = chatReducer(s, { type: 'input', value: '편집한 회사' })
  expect(s.step).toBe('summary')
  expect(buildSubmission(s).company).toBe('편집한 회사')
})

it.each<[string | undefined, string | undefined, boolean]>([
  [undefined, '/d/inquiry', true],
  ['/d/inquiry', undefined, true],
  ['/d/inquiry', '/d/finance', false],
  [undefined, undefined, false],
])('시작 화면 수집 여부 %s → %s가 바뀔 때만 제출 동의를 초기화한다', (page, nextPage, changed) => {
  let s = intake(
    chatReducer(init(), { type: 'identify', token: 'first', claims: { ...claims, page } })
  )
  s = run(s, { type: 'skip' }, { type: 'toConsent' }, { type: 'consent', agree: true })
  expect(s.step).toBe('consent')
  expect(s.submitting).toBe(true)
  s = chatReducer(s, { type: 'identify', token: 'fresh', claims: { ...claims, page: nextPage } })
  expect(s.step).toBe(changed ? 'summary' : 'consent')
  expect(s.submitting).toBe(!changed)
})

it.each(['새 회사', undefined])(
  '미완료 회사 자동 입력은 새 identity의 소속으로 갱신한다: %s',
  (account) => {
    let s = intake(
      chatReducer(
        init({
          fields: {
            phone: { enabled: false, required: false },
            company: { enabled: true, required: false },
            questions: [],
          },
        }),
        { type: 'identify', token: 'first', claims }
      )
    )
    expect(s.current?.kind).toBe('company')
    s = chatReducer(s, {
      type: 'identify',
      token: 'second',
      claims: { ...claims, uid: 'u2', account },
    })
    expect(s.values.company).toBe(account ?? '')
  }
)

it.each([undefined, '수정한 회사', ''])(
  'identity 무효화는 자동 입력만 지우고 완료한 회사 선택을 보존한다: %s',
  (choice) => {
    let s = intake(
      chatReducer(
        init({
          fields: {
            phone: { enabled: false, required: false },
            company: { enabled: true, required: false },
            questions: [],
          },
        }),
        { type: 'identify', token: 'first', claims }
      )
    )
    if (choice !== undefined)
      s = chatReducer(s, choice ? { type: 'input', value: choice } : { type: 'skip' })
    const changed = chatReducer(s, {
      type: 'identify',
      token: 'second',
      claims: { ...claims, uid: 'u2', account: '새 회사' },
    })
    if (choice !== undefined) expect(changed.values.company).toBe(choice)
    s = chatReducer(s, { type: 'identityInvalid' })
    expect(s.values.company).toBe(choice ?? '')
  }
)

describe('로그인 회원 바로 접수(memberIntake)', () => {
  const claims = {
    v: 1 as const,
    uid: 'u1',
    name: '회원',
    email: 'm@x.com',
    account: '의식주의',
    iat: 0,
    exp: 9_999_999_999,
  }
  const fields = {
    phone: { enabled: true, required: false },
    company: { enabled: true, required: false },
    questions: [],
  }
  const member = (over: Partial<PublicInquiryForm> = {}) =>
    chatReducer(init({ memberIntake: true, fields, ...over }), {
      type: 'identify',
      token: 'signed',
      claims,
    })
  const info = [{ id: 'r1', publicQuestion: '수량은?' }]
  const expectCard = (card: ChatState) => {
    expect(card).toMatchObject({ step: 'member', submitting: false })
    expect(card.asks.filter((a) => a.kind !== 'followup')).toEqual([])
    expect(card.messages.at(-1)!.text).toBe(
      '바로 답변드리기 어려운 내용이에요. 아래 계정으로 접수할게요'
    )
    const s = chatReducer(card, { type: 'memberSubmit' })
    expect(s.submitting).toBe(true)
    const body = buildSubmission(s)
    expect(body).not.toHaveProperty('consent')
    expect(body).toMatchObject({ company: '의식주의', identity: 'signed', email: 'm@x.com' })
  }

  it('startCollect: 아무것도 묻지 않고 접수 카드', () => expectCard(intake(member())))

  it('「문의 남기기」는 중립 안내', () => {
    const s = run(
      member(),
      { type: 'send', text: '질문' },
      {
        type: 'faqResult',
        chatId: CID,
        q: '질문',
        result: { kind: 'answer', text: '답', sig: 's' },
      },
      { type: 'leave' }
    )
    expect(s.step).toBe('member')
    expect(s.messages.at(-1)!.text).toBe('아래 계정으로 접수할게요')
  })

  it('advance: 보충 질문에 답하면 접수 카드', () => {
    let s = intake(member({ requiredInfo: info }))
    s = chatReducer(s, { type: 'followupLoaded', questions: [{ id: 'r1', question: '수량은?' }] })
    expect(s.step).toBe('collect')
    expectCard(chatReducer(s, { type: 'input', value: '10개' }))
  })

  it('followupLoaded: 질문이 없으면 접수 카드', () => {
    const s = intake(member({ requiredInfo: info }))
    expectCard(chatReducer(s, { type: 'followupLoaded', questions: [] }))
  })

  it('실패해도 요약으로 가지 않고 카드에서 다시 접수한다', () => {
    let s = run(
      intake(member()),
      { type: 'memberSubmit' },
      { type: 'submitFail', message: '실패', status: 500 }
    )
    expect(s).toMatchObject({ step: 'member', submitting: false, submitError: '실패' })
    s = chatReducer(s, { type: 'memberSubmit' })
    expect(s).toMatchObject({ step: 'member', submitting: true, submitError: null })
  })

  it('400 이면 전체 질문을 되살려 요약·동의로 간다', () => {
    let s = run(
      intake(member()),
      { type: 'memberSubmit' },
      { type: 'submitFail', message: '확인해 주세요', status: 400 }
    )
    expect(s).toMatchObject({ step: 'summary', submitting: false, submitError: '확인해 주세요' })
    expect(s.asks.map((a) => a.kind)).toEqual(['company', 'phone'])
    s = run(s, { type: 'toConsent' }, { type: 'consent', agree: true })
    expect(buildSubmission(s)).toMatchObject({ consent: true, company: '의식주의' })
  })

  it('카드에서 계정이 바뀌면 카드에 남아 다시 확인받는다', () => {
    const s = chatReducer(intake(member()), {
      type: 'identify',
      token: 'other',
      claims: { ...claims, uid: 'u2' },
    })
    expect(s).toMatchObject({ step: 'member', submitting: false })
    expect(s.submitError).toContain('계정이 변경되었어요')
  })

  it('카드에서 이름 없는 계정으로 바뀌면 이름을 묻고 요약', () => {
    const s = chatReducer(intake(member()), {
      type: 'identify',
      token: 'other',
      claims: { ...claims, uid: 'u2', name: undefined },
    })
    // 이름은 서버 필수라 먼저 묻고, 그다음 요약
    expect(s).toMatchObject({ step: 'collect', submitting: false, current: { kind: 'name' } })
    expect(chatReducer(s, { type: 'input', value: '홍길동' }).step).toBe('summary')
  })

  it('접수 중 다시 누르면 그대로', () => {
    const s = chatReducer(intake(member()), { type: 'memberSubmit' })
    expect(chatReducer(s, { type: 'memberSubmit' })).toBe(s)
  })

  it('로그인 확인이 무효가 되면 일반 흐름(요약·동의)으로 돌아간다', () => {
    let s = chatReducer(intake(member()), { type: 'identityInvalid' })
    expect(s.asks.map((a) => a.kind)).toEqual(['name', 'email', 'company', 'phone'])
    s = run(
      s,
      { type: 'input', value: '홍길동' },
      { type: 'input', value: 'hong@x.com' },
      { type: 'skip' },
      { type: 'skip' }
    )
    expect(s.step).toBe('summary')
    s = run(s, { type: 'toConsent' }, { type: 'consent', agree: true })
    expect(buildSubmission(s).consent).toBe(true)
  })

  it('memberIntake 가 꺼진 폼은 이름·이메일만 건너뛰고 요약·동의를 거친다', () => {
    let s = intake(member({ memberIntake: false }))
    expect(s.asks.map((a) => a.kind)).toEqual(['company', 'phone'])
    s = run(s, { type: 'input', value: '팀' }, { type: 'skip' })
    expect(s).toMatchObject({ step: 'summary', submitting: false })
    s = run(s, { type: 'toConsent' }, { type: 'consent', agree: true })
    expect(buildSubmission(s).consent).toBe(true)
  })

  it('비로그인은 전용 폼에서도 기존대로 묻는다', () => {
    const s = intake(init({ memberIntake: true }))
    expect(s).toMatchObject({ step: 'collect', submitting: false })
    expect(s.asks.map((a) => a.kind)).toEqual(['name', 'email', 'phone'])
  })
})
