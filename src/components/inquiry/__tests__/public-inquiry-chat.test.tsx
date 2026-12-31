import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PublicInquiryChat } from '../public-inquiry-chat'
import type { PublicInquiryForm } from '@/lib/inquiry/public-form'

const res = (status: number, body: unknown) => ({
  status,
  ok: status < 300,
  json: async () => body,
})
const fetchMock = jest.fn()

const form: PublicInquiryForm = {
  uuid: 'f1',
  name: '문의',
  brand: { name: '에이엠엘', logoUrl: null },
  fields: {
    phone: { enabled: false, required: false },
    company: { enabled: false, required: false },
    questions: [],
  },
  hasPublicFaq: true,
  retentionMonths: 3,
  chat: {
    enabled: true,
    greeting: '안녕하세요, 에이엠엘입니다.',
    chips: [{ label: '협업 문의', categoryKey: null }],
    fallbackContact: null,
  },
  requiredInfo: [],
  attachments: null,
  consentItems: ['이름', '이메일', '문의 내용(대화 포함)'],
}

function setup() {
  return render(<PublicInquiryChat form={form} token="tok" embed={false} />)
}
const type = (label: string, value: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
  fireEvent.click(screen.getByRole('button', { name: '보내기' }))
}

beforeEach(() => {
  fetchMock.mockReset()
  global.fetch = fetchMock as unknown as typeof fetch
  Element.prototype.scrollIntoView = jest.fn()
})

it('첫 화면에 인사말·칩·고지 두 줄', () => {
  setup()
  expect(screen.getByText('안녕하세요, 에이엠엘입니다.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '협업 문의' })).toBeInTheDocument()
  expect(screen.getByText('개인정보(전화번호 등)는 아직 적지 말아 주세요')).toBeInTheDocument()
  expect(screen.getByText('자동 답변을 위해 질문이 AI로 처리돼요')).toBeInTheDocument()
})

it('FAQ 답변 아래에 자동 답변 표시', async () => {
  fetchMock.mockResolvedValue(res(200, { kind: 'answer', text: '2주 걸려요', sig: 's' }))
  setup()
  type('메시지 입력', '납기가 어떻게 되나요')
  expect(await screen.findByText('2주 걸려요')).toBeInTheDocument()
  expect(screen.getByText('자동 답변 · 틀릴 수 있어요')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '해결됐어요' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '문의 남기기' })).toBeInTheDocument()
})

it('intake → 수집 → 동의 카드(보관 3개월) → 접수 완료에 마스킹 이메일', async () => {
  fetchMock.mockImplementation(async (url: string) => {
    if (url.endsWith('/answer')) return res(200, { kind: 'intake', reason: 'promise' })
    if (url.endsWith('/submissions')) return res(201, { ok: true })
    return res(204, {})
  })
  setup()
  type('메시지 입력', '단가 알려주세요')
  await screen.findByText('성함을 알려 주세요')
  type('메시지 입력', '홍길동')
  type('메시지 입력', 'hong@example.com')
  fireEvent.click(await screen.findByRole('button', { name: '이대로 접수하기' }))
  expect(screen.getByText(/3개월/)).toBeInTheDocument()
  expect(screen.getByText(/문의 내용\(대화 포함\)/)).toBeInTheDocument()
  fireEvent.click(screen.getByLabelText(/동의합니다/))
  fireEvent.click(screen.getByRole('button', { name: '동의하고 접수하기' }))
  expect(await screen.findByText(/h\*\*\*@example\.com/)).toBeInTheDocument()
  const sub = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/submissions'))!
  expect(JSON.parse(sub[1].body)).toMatchObject({
    body: '단가 알려주세요',
    consent: true,
    token: 'tok',
  })
  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/chat-event'))).toBe(true)
  )
  expect(JSON.parse(sub[1].body).website).toBe('')
})

it('해결됐어요 → 접수 요청 없음', async () => {
  fetchMock.mockImplementation(async (url: string) =>
    String(url).endsWith('/answer')
      ? res(200, { kind: 'answer', text: '답', sig: 's' })
      : res(204, {})
  )
  setup()
  type('메시지 입력', '질문')
  fireEvent.click(await screen.findByRole('button', { name: '해결됐어요' }))
  expect(await screen.findByText('도움이 되어 다행이에요')).toBeInTheDocument()
  expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/submissions'))).toBe(false)
})

it('동의하지 않으면 대체 연락처 표시', async () => {
  const f = { ...form, chat: { ...form.chat, fallbackContact: '메일: help@example.com' } }
  fetchMock.mockImplementation(async (url: string) =>
    String(url).endsWith('/answer') ? res(200, { kind: 'intake' }) : res(204, {})
  )
  render(<PublicInquiryChat form={f} token="tok" embed={false} />)
  type('메시지 입력', '질문')
  await screen.findByText('성함을 알려 주세요')
  type('메시지 입력', '홍길동')
  type('메시지 입력', 'hong@example.com')
  fireEvent.click(await screen.findByRole('button', { name: '이대로 접수하기' }))
  fireEvent.click(screen.getByRole('button', { name: '동의하지 않아요' }))
  expect(await screen.findByText('메일: help@example.com')).toBeInTheDocument()
  expect(screen.getByText('동의하지 않으면 접수할 수 없어요')).toBeInTheDocument()
})

it('requiredInfo → followup 본문 전달, 실패하면 질문 없이 진행·유형 표시', async () => {
  const f = { ...form, requiredInfo: [{ id: 'ri1', publicQuestion: '수량은?' }] }
  fetchMock.mockImplementation(async (url: string) => {
    if (String(url).endsWith('/answer')) return res(200, { kind: 'intake' })
    if (String(url).endsWith('/followup')) throw new Error('boom')
    return res(204, {})
  })
  render(<PublicInquiryChat form={f} token="tok" embed={false} />)
  fireEvent.click(screen.getByRole('button', { name: '협업 문의' }))
  type('메시지 입력', '단가 알려주세요')
  await screen.findByText('성함을 알려 주세요')
  const fu = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/followup'))!
  expect(JSON.parse(fu[1].body)).toMatchObject({
    body: '단가 알려주세요',
    token: 'tok',
    website: '',
  })
  type('메시지 입력', '홍길동')
  type('메시지 입력', 'hong@example.com')
  await screen.findByRole('button', { name: '이대로 접수하기' })
  expect(screen.getByText('유형')).toBeInTheDocument()
  expect(screen.getAllByText('협업 문의').length).toBeGreaterThan(0)
})

it('닫기 버튼은 launcher 패널에서만 보이고 inline embed 에는 없다', () => {
  const { unmount } = render(<PublicInquiryChat form={form} token="tok" embed launcher />)
  expect(screen.getByRole('button', { name: '닫기' })).toBeInTheDocument()
  unmount()
  render(<PublicInquiryChat form={form} token="tok" embed />)
  expect(screen.queryByRole('button', { name: '닫기' })).toBeNull()
})

it('answer 요청에 폼 토큰을 싣는다', async () => {
  fetchMock.mockImplementation(async (url: string) =>
    String(url).endsWith('/answer') ? res(200, { kind: 'intake' }) : res(204, {})
  )
  setup()
  type('메시지 입력', '질문')
  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/answer'))).toBe(true)
  )
  const a = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/answer'))!
  expect(JSON.parse(a[1].body).token).toBe('tok')
})

it('preview 는 첫 화면만 그리고 요청·자동 스크롤이 없다', () => {
  render(<PublicInquiryChat form={form} token="" embed preview />)
  expect(screen.getByText('안녕하세요, 에이엠엘입니다.')).toBeInTheDocument()
  const chip = screen.getByRole('button', { name: '협업 문의' })
  expect(chip).toBeDisabled()
  fireEvent.click(chip)
  expect(screen.getByLabelText('메시지 입력')).toBeDisabled()
  expect(screen.getByRole('button', { name: '보내기' })).toBeDisabled()
  expect(screen.getByText('미리보기에서는 대화가 진행되지 않습니다')).toBeInTheDocument()
  expect(fetchMock).not.toHaveBeenCalled()
  expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()
})

const identityToken = (over = {}) => {
  const now = Math.floor(Date.now() / 1000)
  return `${Buffer.from(JSON.stringify({ v: 1, uid: 'u1', name: 'Account', email: 'account@example.com', iat: now, exp: now + 600, ...over })).toString('base64url')}.signature`
}
function identify(
  token: string,
  source: MessageEventSource | null = window.parent,
  identityId?: number
) {
  fireEvent(
    window,
    new MessageEvent('message', {
      source,
      data: { type: 'workdeck-inquiry:identify', token, identityId },
    })
  )
}
async function identityConsent(token: string) {
  setup()
  identify(token)
  type('메시지 입력', '본문 보존')
  fireEvent.click(await screen.findByRole('button', { name: '이대로 접수하기' }))
  fireEvent.click(screen.getByLabelText(/동의합니다/))
  fireEvent.click(screen.getByRole('button', { name: '동의하고 접수하기' }))
}
const submissions = () => fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/submissions'))
function intakeFetch(status = 201) {
  fetchMock.mockImplementation(async (url: string) =>
    String(url).endsWith('/answer')
      ? res(200, { kind: 'intake' })
      : String(url).endsWith('/submissions')
        ? res(status, { reason: status === 409 ? 'IDENTITY_INVALID' : 'IDENTITY_REQUIRED' })
        : res(204, {})
  )
}
it('ready를 보내고 부모 source의 identity만 표시하며 동의 고지를 보여준다', async () => {
  intakeFetch()
  const post = jest.spyOn(window.parent, 'postMessage')
  setup()
  expect(post).toHaveBeenCalledWith({ type: 'workdeck-inquiry:ready' }, '*')
  identify(identityToken(), null)
  expect(screen.queryByText('Account(account@example.com) 계정으로 문의합니다')).toBeNull()
  identify(identityToken())
  expect(screen.getByText('Account(account@example.com) 계정으로 문의합니다')).toBeInTheDocument()
  type('메시지 입력', '본문')
  fireEvent.click(await screen.findByRole('button', { name: '이대로 접수하기' }))
  expect(
    screen.getByText('계정의 이름·이메일이 문의 처리를 위해 함께 전달됩니다')
  ).toBeInTheDocument()
  post.mockRestore()
})
it.each<[Record<string, string> | null, string[]]>([
  [null, []],
  [{}, ['회원 고유 ID']],
  [
    { account: '작업 공간', page: '/d/inquiry' },
    ['회원 고유 ID', '작업 공간 정보', '시작 화면 주소'],
  ],
  [{ accountId: 'space-1' }, ['회원 고유 ID', '작업 공간 정보']],
])('동의 카드에 실제 identity로 전달하는 항목만 고지한다: %j', async (claims, extraItems) => {
  intakeFetch()
  setup()
  if (claims) identify(identityToken(claims))
  type('메시지 입력', '문의 본문')
  if (!claims) {
    await screen.findByText('성함을 알려 주세요')
    type('메시지 입력', '홍길동')
    type('메시지 입력', 'hong@example.com')
  }
  fireEvent.click(await screen.findByRole('button', { name: '이대로 접수하기' }))
  const items = screen.getByText(/^수집 항목:/)
  for (const item of ['회원 고유 ID', '작업 공간 정보', '시작 화면 주소']) {
    if (extraItems.includes(item)) expect(items).toHaveTextContent(item)
    else expect(items).not.toHaveTextContent(item)
  }
  const disclosure = screen.queryByText('계정의 이름·이메일이 문의 처리를 위해 함께 전달됩니다')
  if (claims) expect(disclosure).toBeInTheDocument()
  else expect(disclosure).not.toBeInTheDocument()
})
it('임박한 만료는 새 identify를 기다렸다가 새 서명으로 한 번 접수한다', async () => {
  intakeFetch()
  const post = jest.spyOn(window.parent, 'postMessage')
  const old = identityToken({ exp: Math.floor(Date.now() / 1000) + 30 })
  await identityConsent(old)
  expect(post).toHaveBeenCalledWith({ type: 'workdeck-inquiry:identity-expired' }, '*')
  expect(submissions()).toHaveLength(0)
  identify(old)
  expect(submissions()).toHaveLength(0)
  const fresh = identityToken({ exp: Math.floor(Date.now() / 1000) + 900 })
  identify(fresh)
  await waitFor(() => expect(submissions()).toHaveLength(1))
  expect(JSON.parse(submissions()[0][1].body)).toMatchObject({
    identity: fresh,
    email: 'account@example.com',
    body: '본문 보존',
  })
  post.mockRestore()
})
it('refresh 대기 5초가 지나면 빈 연락처와 동의를 다시 받고 서명 없이 접수한다', async () => {
  intakeFetch()
  await identityConsent(identityToken({ exp: Math.floor(Date.now() / 1000) + 30 }))
  await screen.findByText('성함을 알려 주세요', {}, { timeout: 6500 })
  expect(screen.getByLabelText('메시지 입력')).toHaveValue('')
  type('메시지 입력', '직접 이름')
  type('메시지 입력', 'manual@example.com')
  fireEvent.click(await screen.findByRole('button', { name: '이대로 접수하기' }))
  expect(screen.getByRole('button', { name: '동의하고 접수하기' })).toBeDisabled()
  fireEvent.click(screen.getByLabelText(/동의합니다/))
  fireEvent.click(screen.getByRole('button', { name: '동의하고 접수하기' }))
  await waitFor(() => expect(submissions()).toHaveLength(1))
  expect(JSON.parse(submissions()[0][1].body)).toMatchObject({
    name: '직접 이름',
    email: 'manual@example.com',
    body: '본문 보존',
  })
  expect(JSON.parse(submissions()[0][1].body).identity).toBeUndefined()
}, 10000)
it('409는 빈 연락처 재수집으로 돌아가고 동일 실패 토큰은 무시한다', async () => {
  intakeFetch(409)
  const token = identityToken()
  await identityConsent(token)
  await screen.findByText('성함을 알려 주세요')
  identify(token)
  expect(screen.getByLabelText('메시지 입력')).toHaveValue('')
  expect(screen.queryByText('Account(account@example.com) 계정으로 문의합니다')).toBeNull()
  expect(screen.getByText('본문 보존')).toBeInTheDocument()
  type('메시지 입력', '새 이름')
  type('메시지 입력', 'manual@example.com')
  fireEvent.click(await screen.findByRole('button', { name: '이대로 접수하기' }))
  expect(screen.getByRole('button', { name: '동의하고 접수하기' })).toBeDisabled()
  intakeFetch()
  fireEvent.click(screen.getByLabelText(/동의합니다/))
  fireEvent.click(screen.getByRole('button', { name: '동의하고 접수하기' }))
  await waitFor(() => expect(submissions()).toHaveLength(2))
  expect(JSON.parse(submissions()[1][1].body)).toMatchObject({
    name: '새 이름',
    email: 'manual@example.com',
    body: '본문 보존',
  })
  expect(JSON.parse(submissions()[1][1].body).identity).toBeUndefined()
})
it('401은 갱신 요청을 보내고 본문과 재시도 버튼을 유지한다', async () => {
  intakeFetch(401)
  const post = jest.spyOn(window.parent, 'postMessage')
  await identityConsent(identityToken())
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith({ type: 'workdeck-inquiry:identity-expired' }, '*')
  )
  expect(
    screen.getByText('로그인 후 다시 접수해 주세요. 계정 확인을 새로 요청했어요.')
  ).toBeInTheDocument()
  expect(screen.getByText('본문 보존')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '동의하고 접수하기' })).toBeEnabled()
  const failed = JSON.parse(submissions()[0][1].body).identity
  identify(failed)
  fireEvent.click(screen.getByRole('button', { name: '동의하고 접수하기' }))
  expect(submissions()).toHaveLength(1)
  intakeFetch()
  const fresh = identityToken({ exp: Math.floor(Date.now() / 1000) + 900 })
  identify(fresh)
  await waitFor(() => expect(submissions()).toHaveLength(2))
  expect(JSON.parse(submissions()[1][1].body)).toMatchObject({ identity: fresh, body: '본문 보존' })
  post.mockRestore()
})
it('만료 전 갱신으로 시작 화면 수집이 추가되면 자동 접수하지 않고 새 동의를 받는다', async () => {
  intakeFetch()
  await identityConsent(identityToken({ exp: Math.floor(Date.now() / 1000) + 30 }))
  const fresh = identityToken({ page: '/d/inquiry' })
  identify(fresh)
  fireEvent.click(await screen.findByRole('button', { name: '이대로 접수하기' }))
  expect(screen.getByText(/^수집 항목:/)).toHaveTextContent('시작 화면 주소')
  expect(screen.getByLabelText(/동의합니다/)).not.toBeChecked()
  expect(screen.getByRole('button', { name: '동의하고 접수하기' })).toBeDisabled()
  expect(submissions()).toHaveLength(0)
  fireEvent.click(screen.getByLabelText(/동의합니다/))
  fireEvent.click(screen.getByRole('button', { name: '동의하고 접수하기' }))
  await waitFor(() => expect(submissions()).toHaveLength(1))
  expect(JSON.parse(submissions()[0][1].body)).toMatchObject({ identity: fresh, body: '본문 보존' })
})
it.each<[string | undefined, string | undefined, boolean]>([
  [undefined, '/d/inquiry', true],
  ['/d/inquiry', undefined, true],
  ['/d/inquiry', '/d/finance', false],
])(
  '일반 identify의 시작 화면 수집 여부 %s → %s에 맞춰 재동의한다',
  async (page, nextPage, changed) => {
    intakeFetch()
    setup()
    identify(identityToken({ page }))
    type('메시지 입력', '본문 보존')
    fireEvent.click(await screen.findByRole('button', { name: '이대로 접수하기' }))
    fireEvent.click(screen.getByLabelText(/동의합니다/))
    identify(identityToken({ page: nextPage }))
    if (changed) {
      fireEvent.click(await screen.findByRole('button', { name: '이대로 접수하기' }))
      expect(screen.getByLabelText(/동의합니다/)).not.toBeChecked()
      expect(screen.getByRole('button', { name: '동의하고 접수하기' })).toBeDisabled()
    } else {
      expect(screen.getByLabelText(/동의합니다/)).toBeChecked()
      expect(screen.getByRole('button', { name: '동의하고 접수하기' })).toBeEnabled()
    }
    expect(submissions()).toHaveLength(0)
  }
)
it('갱신된 계정 정보가 달라지면 본문을 보존하고 새 동의를 받는다', async () => {
  intakeFetch()
  await identityConsent(identityToken({ exp: Math.floor(Date.now() / 1000) + 30 }))
  identify(identityToken({ uid: 'u2', name: 'Other', email: 'other@example.com' }))
  expect(submissions()).toHaveLength(0)
  fireEvent.click(await screen.findByRole('button', { name: '이대로 접수하기' }))
  expect(screen.getByRole('button', { name: '동의하고 접수하기' })).toBeDisabled()
  fireEvent.click(screen.getByLabelText(/동의합니다/))
  fireEvent.click(screen.getByRole('button', { name: '동의하고 접수하기' }))
  await waitFor(() => expect(submissions()).toHaveLength(1))
  expect(JSON.parse(submissions()[0][1].body)).toMatchObject({
    email: 'other@example.com',
    body: '본문 보존',
  })
})
it('갱신된 계정에 연락처가 없으면 빈 이름·이메일 질문을 다시 연다', async () => {
  intakeFetch()
  await identityConsent(identityToken({ exp: Math.floor(Date.now() / 1000) + 30 }))
  identify(identityToken({ uid: 'u2', name: '', email: undefined }))
  expect(await screen.findByText('성함을 알려 주세요')).toBeInTheDocument()
  expect(screen.getByLabelText('메시지 입력')).toHaveValue('')
  expect(submissions()).toHaveLength(0)
})
it('unmount는 대기 중인 갱신 타이머를 정리한다', async () => {
  intakeFetch()
  const view = setup()
  identify(identityToken({ exp: Math.floor(Date.now() / 1000) + 30 }))
  type('메시지 입력', '본문')
  fireEvent.click(await screen.findByRole('button', { name: '이대로 접수하기' }))
  const clear = jest.spyOn(global, 'clearTimeout')
  fireEvent.click(screen.getByLabelText(/동의합니다/))
  fireEvent.click(screen.getByRole('button', { name: '동의하고 접수하기' }))
  view.unmount()
  expect(clear).toHaveBeenCalled()
  expect(submissions()).toHaveLength(0)
  clear.mockRestore()
})

it.each([201])(
  'POST 진행 중 계정 변경을 보류하고 기존 %s 응답과 다음 문의를 보존한다',
  async (status) => {
    let settle!: (response: ReturnType<typeof res>) => void
    const pending = new Promise<ReturnType<typeof res>>((resolve) => {
      settle = resolve
    })
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith('/answer')
        ? res(200, { kind: 'intake' })
        : url.endsWith('/submissions')
          ? pending
          : res(204, {})
    )
    const original = identityToken()
    await identityConsent(original)
    expect(submissions()).toHaveLength(1)
    identify(identityToken({ uid: 'u2', name: 'Other', email: 'other@example.com' }))
    const latest = identityToken({ uid: 'u3', name: 'Latest', email: 'latest@example.com' })
    identify(latest)
    expect(screen.getByText('Account(account@example.com) 계정으로 문의합니다')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '동의하고 접수하기' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: '이대로 접수하기' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '동의하고 접수하기' }))
    expect(submissions()).toHaveLength(1)
    await act(async () => {
      settle(res(status, {}))
    })
    expect(await screen.findByText(/a\*\*\*@example\.com/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '다른 문의하기' }))
    expect(screen.getByText('Latest(latest@example.com) 계정으로 문의합니다')).toBeInTheDocument()
    intakeFetch()
    type('메시지 입력', '다음 본문')
    fireEvent.click(await screen.findByRole('button', { name: '이대로 접수하기' }))
    fireEvent.click(screen.getByLabelText(/동의합니다/))
    fireEvent.click(screen.getByRole('button', { name: '동의하고 접수하기' }))
    await waitFor(() => expect(submissions()).toHaveLength(2))
    expect(JSON.parse(submissions().at(-1)![1].body)).toMatchObject({
      identity: latest,
      email: 'latest@example.com',
      body: '다음 본문',
    })
  }
)
it('POST 예외 뒤에는 identity 잠금을 풀고 새 수신 identity를 정상 적용한다', async () => {
  let reject!: (error: Error) => void
  const pending = new Promise((_resolve, rejectRequest) => {
    reject = rejectRequest
  })
  fetchMock.mockImplementation(async (url: string) =>
    url.endsWith('/answer')
      ? res(200, { kind: 'intake' })
      : url.endsWith('/submissions')
        ? pending
        : res(204, {})
  )
  await identityConsent(identityToken())
  identify(identityToken({ uid: 'u2', name: 'Deferred', email: 'deferred@example.com' }))
  await act(async () => {
    reject(new Error('network'))
  })
  identify(identityToken({ uid: 'u3', name: 'Newest', email: 'newest@example.com' }))
  expect(screen.getByText('Newest(newest@example.com) 계정으로 문의합니다')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '이대로 접수하기' })).toBeInTheDocument()
  expect(submissions()).toHaveLength(1)
  intakeFetch()
  fireEvent.click(screen.getByRole('button', { name: '이대로 접수하기' }))
  fireEvent.click(screen.getByLabelText(/동의합니다/))
  fireEvent.click(screen.getByRole('button', { name: '동의하고 접수하기' }))
  fireEvent.click(await screen.findByRole('button', { name: '다른 문의하기' }))
  expect(screen.getByText('Newest(newest@example.com) 계정으로 문의합니다')).toBeInTheDocument()
})

it('POST 대기 중 unmount 후 이전 응답이 새 대화를 바꾸지 않는다', async () => {
  let settle!: (response: ReturnType<typeof res>) => void
  const pending = new Promise<ReturnType<typeof res>>((resolve) => {
    settle = resolve
  })
  fetchMock.mockImplementation(async (url: string) =>
    url.endsWith('/answer')
      ? res(200, { kind: 'intake' })
      : url.endsWith('/submissions')
        ? pending
        : res(204, {})
  )
  const view = setup()
  identify(identityToken())
  type('메시지 입력', '이전 본문')
  fireEvent.click(await screen.findByRole('button', { name: '이대로 접수하기' }))
  fireEvent.click(screen.getByLabelText(/동의합니다/))
  fireEvent.click(screen.getByRole('button', { name: '동의하고 접수하기' }))
  identify(identityToken({ uid: 'u2', name: 'Deferred', email: 'deferred@example.com' }))
  view.unmount()
  setup()
  identify(identityToken({ uid: 'u3', name: 'NewSession', email: 'new@example.com' }))
  await act(async () => {
    settle(res(201, {}))
  })
  expect(screen.getByText('NewSession(new@example.com) 계정으로 문의합니다')).toBeInTheDocument()
  expect(screen.getByLabelText('메시지 입력')).toHaveValue('')
  expect(screen.queryByText('문의가 접수됐어요')).toBeNull()
  expect(submissions()).toHaveLength(1)
})
it('보류한 최신 계정으로 새 문의를 시작하면 소속 기본값도 최신 계정을 따른다', async () => {
  let settle!: (response: ReturnType<typeof res>) => void
  const pending = new Promise<ReturnType<typeof res>>((resolve) => {
    settle = resolve
  })
  fetchMock.mockImplementation(async (url: string) =>
    url.endsWith('/answer')
      ? res(200, { kind: 'intake' })
      : url.endsWith('/submissions')
        ? pending
        : res(204, {})
  )
  const f = { ...form, fields: { ...form.fields, company: { enabled: true, required: false } } }
  render(<PublicInquiryChat form={f} token="tok" embed />)
  identify(identityToken({ account: '이전 소속' }))
  type('메시지 입력', '이전 본문')
  await screen.findByText('소속(학교·기관·회사)을 알려 주세요 (선택)')
  fireEvent.click(screen.getByRole('button', { name: '건너뛰기' }))
  fireEvent.click(await screen.findByRole('button', { name: '이대로 접수하기' }))
  fireEvent.click(screen.getByLabelText(/동의합니다/))
  fireEvent.click(screen.getByRole('button', { name: '동의하고 접수하기' }))
  identify(identityToken({ uid: 'u2', account: '최신 소속' }))
  await act(async () => {
    settle(res(201, {}))
  })
  fireEvent.click(screen.getByRole('button', { name: '다른 문의하기' }))
  type('메시지 입력', '새 본문')
  await screen.findByText('소속(학교·기관·회사)을 알려 주세요 (선택)')
  await waitFor(() => expect(screen.getByLabelText('메시지 입력')).toHaveValue('최신 소속'))
})

it.each([500, 401, 409, 'throw'])(
  '보류된 새 계정은 이전 POST의 %s 실패 뒤 본문을 보존하고 다시 동의를 받는다',
  async (status) => {
    let settle!: (response: ReturnType<typeof res>) => void
    let reject!: (error: Error) => void
    const pending = new Promise<ReturnType<typeof res>>((resolve, rejectRequest) => {
      settle = resolve
      reject = rejectRequest
    })
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith('/answer')
        ? res(200, { kind: 'intake' })
        : url.endsWith('/submissions')
          ? pending
          : res(204, {})
    )
    const post = jest.spyOn(window.parent, 'postMessage')
    await identityConsent(identityToken())
    const latest = identityToken({ uid: 'u2', name: 'Other', email: 'other@example.com' })
    identify(latest, window.parent, 2)
    await act(async () => {
      if (status === 'throw') reject(new Error('network'))
      else
        settle(
          res(Number(status), { reason: status === 401 ? 'IDENTITY_REQUIRED' : 'IDENTITY_INVALID' })
        )
    })
    expect(screen.getByText('Other(other@example.com) 계정으로 문의합니다')).toBeInTheDocument()
    expect(
      post.mock.calls.some(([data]) => data.type === 'workdeck-inquiry:identity-expired')
    ).toBe(false)
    expect(submissions()).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '이대로 접수하기' }))
    expect(screen.getByRole('button', { name: '동의하고 접수하기' })).toBeDisabled()
    intakeFetch()
    fireEvent.click(screen.getByLabelText(/동의합니다/))
    fireEvent.click(screen.getByRole('button', { name: '동의하고 접수하기' }))
    await waitFor(() => expect(submissions()).toHaveLength(2))
    expect(JSON.parse(submissions()[1][1].body)).toMatchObject({
      identity: latest,
      email: 'other@example.com',
      body: '본문 보존',
    })
    post.mockRestore()
  }
)
it('identity-expired는 token 대신 identify의 비밀 아닌 identityId만 반송한다', async () => {
  intakeFetch()
  const post = jest.spyOn(window.parent, 'postMessage')
  setup()
  identify(identityToken({ exp: Math.floor(Date.now() / 1000) + 30 }), window.parent, 7)
  type('메시지 입력', '본문')
  fireEvent.click(await screen.findByRole('button', { name: '이대로 접수하기' }))
  fireEvent.click(screen.getByLabelText(/동의합니다/))
  fireEvent.click(screen.getByRole('button', { name: '동의하고 접수하기' }))
  expect(post).toHaveBeenCalledWith(
    { type: 'workdeck-inquiry:identity-expired', identityId: 7 },
    '*'
  )
  post.mockRestore()
})

it.each(['새 소속', undefined])(
  '회사 질문의 미편집 입력은 새 계정 소속과 동기화한다: %s',
  async (account) => {
    intakeFetch()
    const f = { ...form, fields: { ...form.fields, company: { enabled: true, required: false } } }
    render(<PublicInquiryChat form={f} token="tok" embed />)
    identify(identityToken({ account: '이전 소속' }))
    type('메시지 입력', '문의 본문')
    await screen.findByText('소속(학교·기관·회사)을 알려 주세요 (선택)')
    await waitFor(() => expect(screen.getByLabelText('메시지 입력')).toHaveValue('이전 소속'))
    identify(identityToken({ uid: 'u2', account }))
    expect(screen.getByLabelText('메시지 입력')).toHaveValue(account ?? '')
    if (account) fireEvent.click(screen.getByRole('button', { name: '보내기' }))
    else fireEvent.click(screen.getByRole('button', { name: '건너뛰기' }))
    fireEvent.click(await screen.findByRole('button', { name: '이대로 접수하기' }))
    fireEvent.click(screen.getByLabelText(/동의합니다/))
    fireEvent.click(screen.getByRole('button', { name: '동의하고 접수하기' }))
    await waitFor(() => expect(submissions()).toHaveLength(1))
    expect(JSON.parse(submissions()[0][1].body).company).toBe(account)
  }
)

it.each(['직접 입력한 소속', ''])(
  '회사 질문에서 사용자가 편집한 입력은 계정이 바뀌어도 보존한다: %j',
  async (typed) => {
    intakeFetch()
    const f = { ...form, fields: { ...form.fields, company: { enabled: true, required: false } } }
    render(<PublicInquiryChat form={f} token="tok" embed />)
    identify(identityToken({ account: '이전 소속' }))
    type('메시지 입력', '문의 본문')
    await waitFor(() => expect(screen.getByLabelText('메시지 입력')).toHaveValue('이전 소속'))
    fireEvent.change(screen.getByLabelText('메시지 입력'), { target: { value: typed } })
    identify(identityToken({ uid: 'u2', account: '새 소속' }))
    expect(screen.getByLabelText('메시지 입력')).toHaveValue(typed)
    if (typed) fireEvent.click(screen.getByRole('button', { name: '보내기' }))
    else fireEvent.click(screen.getByRole('button', { name: '건너뛰기' }))
    fireEvent.click(await screen.findByRole('button', { name: '이대로 접수하기' }))
    fireEvent.click(screen.getByLabelText(/동의합니다/))
    fireEvent.click(screen.getByRole('button', { name: '동의하고 접수하기' }))
    await waitFor(() => expect(submissions()).toHaveLength(1))
    expect(JSON.parse(submissions()[0][1].body).company).toBe(typed || undefined)
  }
)
it.each([500, 429])(
  '접수 중 같은 계정의 새 토큰이 오면 %s 실패에도 계정 변경 안내 없이 토큰만 교체한다',
  async (status) => {
    let settle!: (response: ReturnType<typeof res>) => void
    const pending = new Promise<ReturnType<typeof res>>((resolve) => {
      settle = resolve
    })
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith('/answer')
        ? res(200, { kind: 'intake' })
        : url.endsWith('/submissions')
          ? pending
          : res(204, {})
    )
    await identityConsent(identityToken())
    expect(submissions()).toHaveLength(1)
    const refreshed = identityToken({ exp: Math.floor(Date.now() / 1000) + 900 })
    identify(refreshed)
    await act(async () => {
      settle(res(status, {}))
    })
    await waitFor(() =>
      expect(
        screen.queryByText('계정이 변경되었어요. 내용을 확인하고 다시 동의해 주세요.')
      ).toBeNull()
    )
    expect(screen.getByText('본문 보존')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '동의하고 접수하기' })).toBeEnabled()
    intakeFetch()
    fireEvent.click(screen.getByRole('button', { name: '동의하고 접수하기' }))
    await waitFor(() => expect(submissions()).toHaveLength(2))
    expect(JSON.parse(submissions()[1][1].body)).toMatchObject({ identity: refreshed })
  }
)

it('전용 폼 로그인 회원: 접수 카드(사진 첨부)에서 접수, 실패하면 같은 버튼으로 다시', async () => {
  let attempts = 0
  fetchMock.mockImplementation(async (url: string) => {
    if (url.endsWith('/answer')) return res(200, { kind: 'intake', reason: 'promise' })
    if (url.endsWith('/submissions')) return res(++attempts === 1 ? 500 : 201, {})
    return res(204, {})
  })
  render(
    <PublicInquiryChat
      form={{ ...form, memberIntake: true, attachments: { maxFiles: 3, maxBytes: 1024 } }}
      token="tok"
      embed={false}
    />
  )
  const payload = Buffer.from(
    JSON.stringify({
      v: 1,
      uid: 'u1',
      name: '회원',
      email: 'm@example.com',
      account: '의식주의',
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 600,
    })
  ).toString('base64url')
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        source: window.parent,
        data: { type: 'workdeck-inquiry:identify', token: `${payload}.sig` },
      })
    )
  })
  type('메시지 입력', '단가 알려주세요')
  expect(await screen.findByText('회원(m@example.com) 계정으로 접수돼요')).toBeInTheDocument()
  expect(document.querySelector('input[type="file"]')).not.toBeNull()
  expect(screen.queryByRole('button', { name: '이대로 접수하기' })).toBeNull()
  expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/submissions'))).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: '접수하기' }))
  expect(await screen.findByRole('alert')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '접수하기' }))
  expect(await screen.findByText(/m\*\*\*@example\.com 로 보내드려요/)).toBeInTheDocument()
  expect(screen.getByText('접수되었어요. 확인 후 계정 이메일로 답변드릴게요.')).toBeInTheDocument()
  const sent = JSON.parse(
    fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/submissions')).at(-1)![1].body
  )
  expect(attempts).toBe(2)
  expect(sent).not.toHaveProperty('consent')
  expect(sent.identity).toBe(`${payload}.sig`)
  expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/chat-event'))).toBe(true)
})
