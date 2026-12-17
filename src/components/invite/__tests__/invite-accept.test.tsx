import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createClient } from '@/lib/supabase/client'
import { InviteAccept } from '../invite-accept'

jest.mock('next/navigation', () => ({ useRouter: () => ({ replace: jest.fn() }) }))
jest.mock('@/lib/supabase/client', () => ({ createClient: jest.fn() }))
jest.mock('@/lib/auth/mfa-client', () => ({
  fetchWithMfa: (...a: Parameters<typeof fetch>) => global.fetch(...a),
}))

const signInWithOAuth = jest.fn().mockResolvedValue({ error: null })
beforeEach(() => {
  jest.clearAllMocks()
  ;(createClient as jest.Mock).mockReturnValue({ auth: { signInWithOAuth } })
})

it.each(['anonymous', 'needs_password'] as const)(
  '%s 화면에서 Google 로 참여하면 초대 화면으로 돌아오게 OAuth 를 시작한다',
  async (view) => {
    render(<InviteAccept token="tok" view={view} invitePath="/invite/tok" />)
    fireEvent.click(screen.getByRole('button', { name: 'Google 계정으로 참여하기' }))
    await waitFor(() => expect(signInWithOAuth).toHaveBeenCalled())
    expect(signInWithOAuth.mock.calls[0][0]).toEqual({
      provider: 'google',
      options: { redirectTo: `${window.location.origin}/auth/callback?next=%2Finvite%2Ftok` },
    })
  }
)

it('ready 화면에는 Google 버튼이 없다', () => {
  render(<InviteAccept token="tok" view="ready" invitePath="/invite/tok" />)
  expect(screen.queryByRole('button', { name: 'Google 계정으로 참여하기' })).toBeNull()
})

describe('anonymous 이메일 인증 폼', () => {
  const fetchMock = jest.fn()
  beforeEach(() => {
    global.fetch = fetchMock
  })
  const submit = (value = 'a@b.com') => {
    render(<InviteAccept token="tok" view="anonymous" invitePath="/invite/tok" />)
    fireEvent.change(screen.getByLabelText('초대받은 이메일'), { target: { value } })
    fireEvent.click(screen.getByRole('button', { name: '인증 메일 받기' }))
  }
  const reply = (status: number, body: object) =>
    fetchMock.mockResolvedValue({ ok: status < 300, status, json: async () => body })

  it('비밀번호 입력란이 없고 일반 가입 링크도 없다', () => {
    const { container } = render(
      <InviteAccept token="tok" view="anonymous" invitePath="/invite/tok" />
    )
    expect(container.querySelector('input[type="password"]')).toBeNull()
    expect(screen.queryByRole('link', { name: '가입하기' })).toBeNull()
  })

  it('이메일만 보내고 성공하면 안내와 다시 보내기(쿨다운)를 보여 준다', async () => {
    reply(200, { sent: true })
    submit()
    expect(await screen.findByText(/스팸함이나 회사 메일 격리함/)).toBeTruthy()
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ email: 'a@b.com' })
    expect(
      (screen.getByRole('button', { name: /다시 보내기/ }) as HTMLButtonElement).disabled
    ).toBe(true)
  })

  it('이메일이 다르면 안내 문구를 보여 준다', async () => {
    reply(400, { reason: 'email_mismatch' })
    submit('x@y.com')
    expect(await screen.findByText(/초대받은 이메일과 다릅니다/)).toBeTruthy()
  })

  it('이미 계정이 있으면 로그인·비밀번호 찾기 링크를 보여 준다', async () => {
    reply(409, { reason: 'registered' })
    submit()
    expect(await screen.findByText(/이미 워크덱 계정이 있습니다/)).toBeTruthy()
    expect(screen.getAllByRole('link', { name: '로그인' })[0].getAttribute('href')).toBe(
      '/login?redirectTo=%2Finvite%2Ftok'
    )
    expect(screen.getByRole('link', { name: '비밀번호 찾기' })).toBeTruthy()
  })

  it('429는 잠시 후 다시 시도 안내', async () => {
    reply(429, { reason: 'rate_limited' })
    submit()
    expect(await screen.findByText(/잠시 후 다시 시도하세요/)).toBeTruthy()
  })
})

describe('needs_password 비밀번호 설정', () => {
  const getUser = jest.fn()
  const signInWithPassword = jest.fn()
  const fetchMock = jest.fn()
  beforeEach(() => {
    global.fetch = fetchMock
    getUser.mockResolvedValue({ data: { user: { email: 'a@b.com' } } })
    signInWithPassword.mockResolvedValue({ error: null })
    ;(createClient as jest.Mock).mockReturnValue({
      auth: { signInWithOAuth, getUser, signInWithPassword },
    })
  })
  const submit = () => {
    render(<InviteAccept token="tok" view="needs_password" invitePath="/invite/tok" />)
    const input = document.querySelector('input[type="password"]') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'Password1!' } })
    fireEvent.click(screen.getByRole('button', { name: '비밀번호 정하고 참여하기' }))
  }

  it('서버 라우트로 설정하고 새 비밀번호로 다시 로그인한 뒤 수락한다', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) })
    submit()
    await waitFor(() => expect(signInWithPassword).toHaveBeenCalled())
    expect(signInWithPassword).toHaveBeenCalledWith({ email: 'a@b.com', password: 'Password1!' })
    const post = fetchMock.mock.calls.find((c) => c[1]?.method === 'POST' && c[0] === '/api/account/password')
    expect(JSON.parse(post![1].body)).toEqual({ newPassword: 'Password1!' })
    await waitFor(() =>
      expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith('/accept'))).toBe(true)
    )
  })

  it('서버 설정이 실패하면 메시지를 보이고 로그인·수락하지 않는다', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ message: '더 안전한 비밀번호를 입력하세요' }),
    })
    submit()
    expect(await screen.findByText('더 안전한 비밀번호를 입력하세요')).toBeTruthy()
    expect(signInWithPassword).not.toHaveBeenCalled()
    expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith('/accept'))).toBe(false)
  })

  it('다시 로그인에 실패하면 안내하고 수락하지 않는다', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) })
    signInWithPassword.mockResolvedValue({ error: { message: 'x' } })
    submit()
    expect(await screen.findByText(/새 비밀번호로 다시 로그인해 주세요/)).toBeTruthy()
    expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith('/accept'))).toBe(false)
  })

  it('이미 비밀번호가 있는 계정이면 설정 없이 바로 수락한다', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ hasPassword: true }) })
    submit()
    await waitFor(() =>
      expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith('/accept'))).toBe(true)
    )
    expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'POST' && c[0] === '/api/account/password')).toBe(false)
    expect(signInWithPassword).not.toHaveBeenCalled()
  })
})
