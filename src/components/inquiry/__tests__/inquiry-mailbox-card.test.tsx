import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import {
  InquiryMailboxCard,
  gmailNav,
  mailboxErrorText,
  mailboxLabel,
} from '../inquiry-mailbox-card'

const replace = jest.fn()
let search = ''
jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
  usePathname: () => '/d/inquiry/settings',
  useSearchParams: () => new URLSearchParams(search),
}))
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))
const fetchWithMfa = jest.fn()
jest.mock('@/lib/auth/mfa-client', () => ({
  fetchWithMfa: (...a: unknown[]) => fetchWithMfa(...a),
  redirectIfMfaRequired: async () => false,
}))

const json = (status: number, body: unknown) => ({
  status,
  ok: status < 300,
  json: async () => body,
})
const mailboxes = [
  { id: 'm1', emailAddress: 'a@x.kr', status: 'ACTIVE', lastError: null },
  { id: 'm2', emailAddress: 'b@x.kr', status: 'REAUTH_REQUIRED', lastError: 'invalid_grant' },
]
const fetchMock = jest.fn()
const REDIRECT = 'https://app.test/api/d/inquiry/gmail/callback'
let gmailClient: { clientId: string; hasSecret: boolean } | null = null

beforeEach(() => {
  search = ''
  jest.clearAllMocks()
  gmailClient = { clientId: 'cid-1.apps.googleusercontent.com', hasSecret: true }
  fetchMock.mockImplementation(async (url: string) =>
    url === '/api/d/inquiry/settings'
      ? json(200, { gmailClient, gmailRedirectUri: REDIRECT })
      : json(200, { mailboxes })
  )
  global.fetch = fetchMock as unknown as typeof fetch
})

// secret 이 저장돼 있으면 연동 정보가 접혀 있다 — 요약 줄을 눌러 펼친다
const openClient = async () =>
  fireEvent.click(await screen.findByRole('button', { name: /^Client ID …/ }))

it('메일함 상태 Badge 와 사람 문구를 보여 준다', async () => {
  render(<InquiryMailboxCard />)
  expect(await screen.findByText('연결됨')).toBeTruthy()
  expect(screen.getByText('다시 연결 필요')).toBeTruthy()
  expect(screen.getByText('Gmail 인증이 만료되었습니다. 다시 연결해 주세요.')).toBeTruthy()
})

it('연결 해제는 확인창을 거쳐 DELETE 한다', async () => {
  render(<InquiryMailboxCard />)
  fireEvent.click(await screen.findByRole('button', { name: 'a@x.kr 연결 해제' }))
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false) // 확인 전에는 DELETE 없음
  expect(await screen.findByText(/서드파티 앱에서 직접 철회/)).toBeTruthy()
  fireEvent.click(
    (await screen.findAllByRole('button', { name: '연결 해제' })).find((b) =>
      b.closest('[role=alertdialog]')
    )!
  )
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith('/api/d/inquiry/mailboxes/m1', { method: 'DELETE' })
  )
})

it('Gmail 연결은 install 응답 url 로 이동하고, 실패 메시지는 그대로 보여 준다', async () => {
  const assign = jest.spyOn(gmailNav, 'go').mockImplementation(() => {})
  fetchWithMfa.mockResolvedValueOnce(json(200, { url: 'https://accounts.google.com/x' }))
  render(<InquiryMailboxCard />)
  fireEvent.click(await screen.findByRole('button', { name: 'Gmail 연결' }))
  await waitFor(() => expect(assign).toHaveBeenCalledWith('https://accounts.google.com/x'))
  expect(fetchWithMfa).toHaveBeenCalledWith('/api/d/inquiry/gmail/install', { method: 'POST' })

  fetchWithMfa.mockResolvedValueOnce(json(409, { message: '먼저 저장해 주세요' }))
  fireEvent.click(screen.getByRole('button', { name: 'Gmail 연결' }))
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('먼저 저장해 주세요'))
})

it('Google 연동 정보가 없으면 [Gmail 연결]이 비활성이고 안내가 보인다', async () => {
  gmailClient = null
  render(<InquiryMailboxCard />)
  expect(await screen.findByText(/연동 정보를 저장하면 Gmail을 연결/)).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Gmail 연결' }) as HTMLButtonElement).disabled).toBe(
    true
  )
})

it('저장된 secret 은 값 없이 placeholder 로만 알리고, 리디렉션 URI 를 읽기 전용으로 보여 준다', async () => {
  render(<InquiryMailboxCard />)
  await openClient()
  const secret = (await screen.findByLabelText('Client secret')) as HTMLInputElement
  expect(secret.type).toBe('password')
  expect(secret.value).toBe('')
  expect(secret.placeholder).toBe('저장됨 — 바꿀 때만 입력')
  const uri = screen.getByLabelText('승인된 리디렉션 URI') as HTMLInputElement
  expect(uri.value).toBe(REDIRECT)
  expect(uri.readOnly).toBe(true)
})

it('같은 Client ID 로 저장하면 확인창 없이 PUT(fetchWithMfa), secret 은 입력했을 때만 보낸다', async () => {
  fetchWithMfa.mockResolvedValueOnce(json(200, { gmailClient, reauthMailboxes: 0 }))
  render(<InquiryMailboxCard />)
  await openClient()
  fireEvent.click(await screen.findByRole('button', { name: '연동 정보 저장' }))
  await waitFor(() => expect(fetchWithMfa).toHaveBeenCalled())
  const [url, init] = fetchWithMfa.mock.calls[0]
  expect(url).toBe('/api/d/inquiry/gmail/client')
  expect(init.method).toBe('PUT')
  expect(JSON.parse(init.body)).toEqual({ clientId: 'cid-1.apps.googleusercontent.com' })
})

it('Client ID 를 바꾸면(연결된 메일함 있음) 확인창을 거친 뒤에만 저장한다', async () => {
  fetchWithMfa.mockResolvedValueOnce(json(200, {}))
  render(<InquiryMailboxCard />)
  await openClient()
  fireEvent.change(await screen.findByLabelText('Client ID'), {
    target: { value: 'cid-2.apps.googleusercontent.com' },
  })
  fireEvent.change(screen.getByLabelText('Client secret'), {
    target: { value: 'GOCSPX-new-secret' },
  })
  fireEvent.click(screen.getByRole('button', { name: '연동 정보 저장' }))
  expect(
    await screen.findByText('연결된 메일함은 다시 연결해야 합니다', { exact: false })
  ).toBeTruthy()
  expect(fetchWithMfa).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '바꾸고 저장' }))
  await waitFor(() => expect(fetchWithMfa).toHaveBeenCalledTimes(1))
  expect(JSON.parse(fetchWithMfa.mock.calls[0][1].body)).toEqual({
    clientId: 'cid-2.apps.googleusercontent.com',
    clientSecret: 'GOCSPX-new-secret',
  })
})

it('secret 이 저장돼 있으면 연동 정보는 접히고 요약 줄만 보인다', async () => {
  render(<InquiryMailboxCard />)
  expect(await screen.findByRole('button', { name: 'Client ID …nt.com 저장됨' })).toBeTruthy()
  expect(screen.queryByLabelText('Client secret')).toBeNull()
})

it('secret 이 없으면 연동 정보가 펼쳐져 있다', async () => {
  gmailClient = null
  render(<InquiryMailboxCard />)
  expect(await screen.findByLabelText('Client secret')).toBeTruthy()
})

it('lastError invalid_client·client_changed 는 사람 문구로 바뀐다', () => {
  expect(mailboxErrorText('invalid_client')).toBe(
    'Google 연동 정보(Client ID·Secret)를 확인해 주세요.'
  )
  expect(mailboxErrorText('client_changed')).toBe(
    'Google 연동 정보가 바뀌었습니다. 다시 연결해 주세요.'
  )
})

it('?gmail= 결과를 토스트로 보여 주고 주소에서 지운다', async () => {
  search = 'tab=general&gmail=scope_missing'
  render(<InquiryMailboxCard />)
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('메일 보내기 권한을 허용해 주세요'))
  expect(replace).toHaveBeenCalledWith('/d/inquiry/settings?tab=general')
})

it('발신 주소 저장 — PATCH 로 보내고, 서버 오류 문구는 입력 아래에 보여 준다', async () => {
  render(<InquiryMailboxCard />)
  const input = (await screen.findAllByLabelText('발신 주소'))[0]
  fireEvent.change(input, { target: { value: 'cs@x.kr' } })
  fetchWithMfa.mockResolvedValueOnce(
    json(400, {
      message: 'Gmail 「다른 주소에서 메일 보내기」에 등록·인증된 주소만 쓸 수 있습니다',
    })
  )
  fireEvent.click(screen.getByRole('button', { name: 'a@x.kr 발신 주소 저장' }))
  expect(await screen.findByRole('alert')).toHaveProperty(
    'textContent',
    'Gmail 「다른 주소에서 메일 보내기」에 등록·인증된 주소만 쓸 수 있습니다'
  )
  const [url, init] = fetchWithMfa.mock.calls.find(([, i]) => i?.method === 'PATCH')!
  expect(url).toBe('/api/d/inquiry/mailboxes/m1')
  expect(JSON.parse(init.body)).toEqual({ sendAsAddress: 'cs@x.kr' })
})

it('mailboxLabel — 발신 주소가 있으면 `주소 (계정 주소 계정)`', () => {
  expect(mailboxLabel({ emailAddress: 'a@x.kr', sendAsAddress: 'cs@x.kr' })).toBe(
    'cs@x.kr (a@x.kr 계정)'
  )
  expect(mailboxLabel({ emailAddress: 'a@x.kr', sendAsAddress: null })).toBe('a@x.kr')
})
