import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import SignupPage from '../page'
import {
  isInstantSignupEnabled,
  isLeadGateEnabled,
  verifyLeadToken,
} from '@/lib/marketing/lead-signup'
import { isEmailJoined } from '@/lib/marketing/lead-auth-user'
import { getReleasedDeckIds } from '@/lib/billing/deck-release'
const auth = {
  signInWithOAuth: jest.fn().mockResolvedValue({ error: null }),
  signUp: jest.fn().mockResolvedValue({ error: null }),
  signInWithPassword: jest.fn().mockResolvedValue({ error: null }),
  signOut: jest.fn().mockResolvedValue({ error: null }),
}
const router = { push: jest.fn(), refresh: jest.fn() }
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))
jest.mock('next/navigation', () => ({ useRouter: () => router }))
jest.mock('@/lib/supabase/client', () => ({ createClient: () => ({ auth }) }))
jest.mock('@/lib/marketing/lead-signup', () => ({
  isLeadGateEnabled: jest.fn(),
  isInstantSignupEnabled: jest.fn(),
  verifyLeadToken: jest.fn(),
}))
jest.mock('@/lib/marketing/lead-auth-user', () => ({ isEmailJoined: jest.fn() }))
jest.mock('@/lib/billing/deck-release', () => ({ getReleasedDeckIds: jest.fn() }))
const v1 = (lead: object) => ({ lead, version: 1, expired: false }) as never
const v2 = (lead: object, expired = false) => ({ lead, version: 2, expired }) as never
const recruitingLead = { email: 'lead@example.com', deck: 'recruiting' }
const fillAndSubmit = (button: string) => {
  fireEvent.change(screen.getByPlaceholderText('홍길동'), { target: { value: '테스트' } })
  for (const input of screen.getAllByPlaceholderText('••••••••'))
    fireEvent.change(input, { target: { value: 'Password1!' } })
  fireEvent.click(screen.getByRole('button', { name: button }))
}
const fetchMock = jest.fn()
beforeEach(() => {
  global.fetch = fetchMock
  fetchMock.mockReset()
  jest.clearAllMocks()
  jest.mocked(isLeadGateEnabled).mockReturnValue(true)
  jest.mocked(isInstantSignupEnabled).mockReturnValue(true)
  jest.mocked(isEmailJoined).mockResolvedValue(false)
  jest.mocked(verifyLeadToken).mockResolvedValue(null)
  jest.mocked(getReleasedDeckIds).mockResolvedValue(['recruiting'])
})
it('토큰 없거나 무효면 이메일 폼 대신 도입 문의와 Google 버튼을 보여준다', async () => {
  render(await SignupPage({ searchParams: Promise.resolve({ lead: 'bad' }) }))
  expect(screen.queryByPlaceholderText('name@example.com')).not.toBeInTheDocument()
  expect(screen.getByRole('link', { name: '도입 문의하기' })).toHaveAttribute(
    'href',
    expect.stringContaining('/recruiting#lead-form')
  )
  expect(
    screen.getByRole('button', { name: '이미 문의했다면 Google 계정으로 계속' })
  ).toBeInTheDocument()
})
it('유효한 토큰이면 리드 이메일을 미리 채우고 고정한다', async () => {
  jest
    .mocked(verifyLeadToken)
    .mockResolvedValue(v1({ email: 'lead@example.com', deck: 'recruiting' }))
  render(await SignupPage({ searchParams: Promise.resolve({ lead: 'signed' }) }))
  const input = screen.getByPlaceholderText('name@example.com')
  expect(input).toHaveValue('lead@example.com')
  expect(input).toHaveAttribute('readonly')
  expect(screen.getByText('이 이메일의 Google 계정으로 계속해 주세요.')).toBeInTheDocument()
})
it('off면 원래 가입 폼을 복구하고 이메일을 고정하지 않는다', async () => {
  jest.mocked(isLeadGateEnabled).mockReturnValue(false)
  render(await SignupPage({ searchParams: Promise.resolve({ email: 'normal@example.com' }) }))
  const input = screen.getByPlaceholderText('name@example.com')
  expect(input).toHaveValue('normal@example.com')
  expect(input).not.toHaveAttribute('readonly')
})
it('blocked 안내에서는 다른 Google 계정을 고를 수 있다', async () => {
  render(await SignupPage({ searchParams: Promise.resolve({ blocked: 'lead' }) }))
  expect(screen.getByRole('alert')).toHaveTextContent('도입 문의에 남긴 이메일과 다른 계정입니다')
  fireEvent.click(screen.getByRole('button', { name: '다른 Google 계정으로 계속' }))
  await waitFor(() =>
    expect(auth.signInWithOAuth).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({ queryParams: { prompt: 'select_account' } }),
      })
    )
  )
})

it('blocked 화면에서 세션을 종료한 뒤 이메일 로그인으로 이동한다', async () => {
  render(await SignupPage({ searchParams: Promise.resolve({ blocked: 'lead' }) }))
  fireEvent.click(screen.getByRole('button', { name: '다른 계정으로 로그인' }))
  await waitFor(() => expect(router.push).toHaveBeenCalledWith('/login'))
  expect(auth.signOut).toHaveBeenCalled()
  expect(auth.signOut.mock.invocationCallOrder[0]).toBeLessThan(
    router.push.mock.invocationCallOrder[0]
  )
})
it('이메일 가입 metadata에 원래 업무 목적지를 싣고 lead token 은 싣지 않는다', async () => {
  jest
    .mocked(verifyLeadToken)
    .mockResolvedValue(v1({ email: 'lead@example.com', deck: 'recruiting' }))
  render(await SignupPage({ searchParams: Promise.resolve({ lead: 'id.signed' }) }))
  fireEvent.change(screen.getByPlaceholderText('홍길동'), { target: { value: '테스트' } })
  for (const input of screen.getAllByPlaceholderText('••••••••'))
    fireEvent.change(input, { target: { value: 'Password1!' } })
  fireEvent.click(screen.getByRole('button', { name: '회원가입' }))
  await waitFor(() => expect(auth.signUp).toHaveBeenCalled())
  expect(auth.signUp.mock.calls[0][0].options.data).not.toHaveProperty('lead_token')
  expect(auth.signUp.mock.calls[0][0]).toMatchObject({
    email: 'lead@example.com',
    options: {
      data: {
        signup_next: encodeURIComponent('/my-deck?subscribe=recruiting'),
      },
    },
  })
})
it('준비중 업무 리드는 기본 목적지에 subscribe 를 붙이지 않는다', async () => {
  jest.mocked(getReleasedDeckIds).mockResolvedValue([])
  jest
    .mocked(verifyLeadToken)
    .mockResolvedValue(v1({ email: 'lead@example.com', deck: 'recruiting' }))
  render(await SignupPage({ searchParams: Promise.resolve({ lead: 'id.signed' }) }))
  fireEvent.change(screen.getByPlaceholderText('홍길동'), { target: { value: '테스트' } })
  for (const input of screen.getAllByPlaceholderText('••••••••'))
    fireEvent.change(input, { target: { value: 'Password1!' } })
  fireEvent.click(screen.getByRole('button', { name: '회원가입' }))
  await waitFor(() => expect(auth.signUp).toHaveBeenCalled())
  expect(auth.signUp.mock.calls[0][0].options.data.signup_next).toBe(encodeURIComponent('/my-deck'))
})

describe('v2 가입 링크 상태', () => {
  const render2 = async () =>
    render(await SignupPage({ searchParams: Promise.resolve({ lead: 'id.1234567890.sig' }) }))

  it('A: 유효한 v2 는 이메일 고정 폼과 「가입하고 바로 시작」을 보여준다', async () => {
    jest.mocked(verifyLeadToken).mockResolvedValue(v2(recruitingLead))
    await render2()
    expect(screen.getByPlaceholderText('name@example.com')).toHaveAttribute('readonly')
    expect(screen.getByRole('button', { name: '가입하고 바로 시작' })).toBeInTheDocument()
    // CardDescription 자리(기존 「가입 후 필요한 업무를 골라 시작하세요」 대체)
    const desc = screen.getByText(
      '도입 문의한 메일로 받은 링크라 이메일 인증 없이 바로 시작합니다.'
    )
    expect(desc).toHaveClass('text-muted-foreground')
    expect(desc.closest('[data-slot="card-header"]') ?? desc.parentElement).toContainElement(desc)
    expect(screen.queryByText('가입 후 필요한 업무를 골라 시작하세요')).not.toBeInTheDocument()
    expect(isEmailJoined).toHaveBeenCalledWith('lead@example.com')
  })
  it('A 제출: API → signInWithPassword → 작업 공간 만들기(목적지 유지), 이메일 인증 호출 없음', async () => {
    jest.mocked(verifyLeadToken).mockResolvedValue(v2(recruitingLead))
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) })
    await render2()
    fillAndSubmit('가입하고 바로 시작')
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith(
        `/workspace-setup?redirectTo=${encodeURIComponent('/my-deck?subscribe=recruiting')}`
      )
    )
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/auth/lead-signup')
    const sent = JSON.parse(init.body)
    expect(sent).toMatchObject({ token: 'id.1234567890.sig', password: 'Password1!' })
    expect(sent).not.toHaveProperty('email')
    expect(auth.signInWithPassword).toHaveBeenCalledWith({
      email: 'lead@example.com',
      password: 'Password1!',
    })
    expect(auth.signUp).not.toHaveBeenCalled()
  })
  it('A: NEEDS_EMAIL_CONFIRM 이면 기존 인증 메일 흐름으로 넘어간다', async () => {
    jest.mocked(verifyLeadToken).mockResolvedValue(v2(recruitingLead))
    fetchMock.mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ code: 'NEEDS_EMAIL_CONFIRM' }),
    })
    await render2()
    fillAndSubmit('가입하고 바로 시작')
    await waitFor(() => expect(auth.signUp).toHaveBeenCalled())
    expect(auth.signInWithPassword).not.toHaveBeenCalled()
  })
  it('B: 이미 가입한 이메일은 폼·Google 없이 로그인 버튼만', async () => {
    jest.mocked(verifyLeadToken).mockResolvedValue(v2(recruitingLead))
    jest.mocked(isEmailJoined).mockResolvedValue(true)
    await render2()
    expect(screen.getByText('이미 가입한 이메일입니다')).toBeInTheDocument()
    expect(screen.queryByPlaceholderText('name@example.com')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Google/ })).not.toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: '로그인' })[0]).toHaveAttribute(
      'href',
      `/login?redirectTo=${encodeURIComponent('/my-deck?subscribe=recruiting')}`
    )
  })
  it.each([
    ['만료', { expired: true }],
    ['재발송으로 폐기', { expired: true, revoked: true }],
  ])('C: %s된 v2 는 가입자여도 B 가 아니라 새 링크 받기(가입 여부 조회 없음)', async (_, state) => {
    jest.mocked(isEmailJoined).mockResolvedValue(true)
    jest.mocked(verifyLeadToken).mockResolvedValue({
      lead: recruitingLead,
      version: 2,
      ...state,
    } as never)
    await render2()
    expect(screen.getByText('가입 링크가 만료되었습니다')).toBeInTheDocument()
    expect(screen.queryByText('이미 가입한 이메일입니다')).not.toBeInTheDocument()
    expect(isEmailJoined).not.toHaveBeenCalled()
  })
  it('v1 은 가입자여도 B 를 보여 주지 않고 가입 여부를 조회하지 않는다(오라클 방지)', async () => {
    jest.mocked(isEmailJoined).mockResolvedValue(true)
    jest.mocked(verifyLeadToken).mockResolvedValue(v1(recruitingLead))
    await render2()
    expect(screen.queryByText('이미 가입한 이메일입니다')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '회원가입' })).toBeInTheDocument()
    expect(isEmailJoined).not.toHaveBeenCalled()
  })
  it('토큰 검증이 예외를 던져도 페이지는 도입 문의 안내로 렌더된다', async () => {
    jest.mocked(verifyLeadToken).mockRejectedValue(new Error('db'))
    await render2()
    expect(screen.getByRole('link', { name: '도입 문의하기' })).toBeInTheDocument()
  })
  it('C: 재발송으로 폐기된 v2 도 새 링크 받기 화면', async () => {
    jest.mocked(verifyLeadToken).mockResolvedValue({
      lead: recruitingLead,
      version: 2,
      expired: true,
      revoked: true,
    } as never)
    await render2()
    expect(screen.getByText('가입 링크가 만료되었습니다')).toBeInTheDocument()
    expect(screen.queryByPlaceholderText('name@example.com')).not.toBeInTheDocument()
  })
  it('C: 만료된 v2 는 새 링크 받기 — 눌러야 재발송 API 를 부르고 GET 은 호출 없음', async () => {
    jest.mocked(verifyLeadToken).mockResolvedValue(v2(recruitingLead, true))
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true }) })
    await render2()
    expect(screen.getByText('가입 링크가 만료되었습니다')).toBeInTheDocument()
    expect(screen.queryByPlaceholderText('name@example.com')).not.toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '새 가입 링크 메일로 받기' }))
    await screen.findByText('메일을 보냈습니다. 받은편지함을 확인해 주세요.')
    expect(fetchMock.mock.calls[0][0]).toBe('/api/auth/lead-signup/resend')
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ token: 'id.1234567890.sig' })
  })
  it('v1 은 기존 인증 메일 폼, 무효 토큰은 도입 문의 안내', async () => {
    jest.mocked(verifyLeadToken).mockResolvedValue(v1(recruitingLead))
    const first = await render2()
    expect(screen.getByRole('button', { name: '회원가입' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '가입하고 바로 시작' })).not.toBeInTheDocument()
    first.unmount()
    jest.mocked(verifyLeadToken).mockResolvedValue(null)
    await render2()
    expect(screen.getByRole('link', { name: '도입 문의하기' })).toBeInTheDocument()
  })
  it('긴급 차단 off 면 만료된 v2 라도 가입자는 B(C 화면이 없으므로)', async () => {
    jest.mocked(isInstantSignupEnabled).mockReturnValue(false)
    jest.mocked(isEmailJoined).mockResolvedValue(true)
    jest.mocked(verifyLeadToken).mockResolvedValue(v2(recruitingLead, true))
    await render2()
    expect(screen.getByText('이미 가입한 이메일입니다')).toBeInTheDocument()
  })
  it('긴급 차단 스위치 off 면 v2 도 기존 인증 메일 폼(만료여도)으로 보여준다', async () => {
    jest.mocked(isInstantSignupEnabled).mockReturnValue(false)
    jest.mocked(verifyLeadToken).mockResolvedValue(v2(recruitingLead, true))
    await render2()
    expect(screen.getByRole('button', { name: '회원가입' })).toBeInTheDocument()
    expect(screen.queryByText('가입 링크가 만료되었습니다')).not.toBeInTheDocument()
  })

  it('가입 여부 조회가 실패하면 바로 가입 대신 기존 인증 메일 폼', async () => {
    jest.mocked(isEmailJoined).mockRejectedValue(new Error('permission denied for schema auth'))
    jest.mocked(verifyLeadToken).mockResolvedValue(v2(recruitingLead))
    await render2()
    expect(screen.getByRole('button', { name: '회원가입' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '가입하고 바로 시작' })).not.toBeInTheDocument()
    expect(screen.queryByText('이미 가입한 이메일입니다')).not.toBeInTheDocument()
  })
  it('스위치 off 면 재발송으로 폐기된 v2 도 기존 인증 메일 폼(바로 가입 아님)', async () => {
    jest.mocked(isInstantSignupEnabled).mockReturnValue(false)
    jest.mocked(verifyLeadToken).mockResolvedValue({
      lead: recruitingLead,
      version: 2,
      expired: true,
      revoked: true,
    } as never)
    await render2()
    expect(screen.getByRole('button', { name: '회원가입' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '가입하고 바로 시작' })).not.toBeInTheDocument()
  })

  describe('A 제출 응답별 안내', () => {
    const submit = async (res: object | null) => {
      jest.mocked(verifyLeadToken).mockResolvedValue(v2(recruitingLead))
      if (res) fetchMock.mockResolvedValue(res)
      else fetchMock.mockRejectedValue(new Error('offline'))
      await render2()
      fillAndSubmit('가입하고 바로 시작')
    }
    const err = (status: number, code?: string) => ({
      ok: false,
      status,
      json: async () => (code ? { code } : {}),
    })
    it.each([
      ['EXPIRED', 400],
      ['INVALID', 400],
      ['ALREADY_JOINED', 409],
    ])('%s 는 화면을 새로고침해 서버 상태(C·B)로 보낸다', async (code, status) => {
      await submit(err(status, code))
      await waitFor(() => expect(router.refresh).toHaveBeenCalled())
      expect(auth.signUp).not.toHaveBeenCalled()
      expect(toast.error).not.toHaveBeenCalled()
    })
    it('DISABLED 는 기존 인증 메일 가입으로 넘어간다', async () => {
      await submit(err(400, 'DISABLED'))
      await waitFor(() => expect(auth.signUp).toHaveBeenCalled())
    })
    it('WEAK_PASSWORD 는 비밀번호 변경 안내', async () => {
      await submit(err(400, 'WEAK_PASSWORD'))
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          '비밀번호가 너무 쉽습니다. 다른 비밀번호를 입력해 주세요.'
        )
      )
    })
    it('429 는 잠시 후 재시도 안내', async () => {
      await submit(err(429, 'RATE_LIMITED'))
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          '요청이 너무 잦습니다. 잠시 후 다시 시도해 주세요.'
        )
      )
    })
    it('INVALID_INPUT 은 입력 확인 안내', async () => {
      await submit(err(400, 'INVALID_INPUT'))
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('입력한 내용을 확인해 주세요.'))
    })
    it('500·네트워크 오류는 일반 실패 안내이고 버튼이 다시 활성화된다', async () => {
      await submit(err(500, 'FAILED'))
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith('가입에 실패했습니다. 잠시 후 다시 시도해 주세요.')
      )
      expect(screen.getByRole('button', { name: '가입하고 바로 시작' })).toBeEnabled()
      jest.mocked(toast.error).mockClear()
      cleanup()
      await submit(null)
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith('가입에 실패했습니다. 잠시 후 다시 시도해 주세요.')
      )
    })
    it('API 성공 뒤 로그인 실패면 가입 완료 안내 후 로그인 화면(목적지 유지)', async () => {
      auth.signInWithPassword.mockResolvedValueOnce({ error: new Error('x') })
      await submit({ ok: true, status: 200, json: async () => ({ ok: true }) })
      await waitFor(() =>
        expect(router.push).toHaveBeenCalledWith(
          `/login?redirectTo=${encodeURIComponent('/my-deck?subscribe=recruiting')}`
        )
      )
      expect(toast.error).toHaveBeenCalledWith('가입은 완료됐습니다. 로그인해 주세요.')
      expect(router.push).not.toHaveBeenCalledWith(expect.stringContaining('/workspace-setup'))
    })
  })
})
