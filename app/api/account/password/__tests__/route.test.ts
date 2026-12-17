/** @jest-environment node */
import { GET, POST } from '../route'

const mockGetUser = jest.fn()
const mockRequireAal2 = jest.fn()
const mockQueryRaw = jest.fn()
const mockSignIn = jest.fn()
const mockSignOut = jest.fn()
const mockUpdateUserById = jest.fn()
let mockRateOk = true

jest.mock('@/hooks/use-user', () => ({ getUser: () => mockGetUser() }))
const mockRequireFresh = jest.fn()
const mockAal = jest.fn()
jest.mock('@/lib/auth/mfa', () => ({
  requireAal2: () => mockRequireAal2(),
  requireFreshAal2: () => mockRequireFresh(),
}))
jest.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { mfa: { getAuthenticatorAssuranceLevel: mockAal } } }),
}))
jest.mock('@/lib/hiring/applications', () => ({ checkRateLimit: () => mockRateOk }))
jest.mock('@/lib/prisma', () => ({
  prisma: { $queryRaw: (...a: unknown[]) => mockQueryRaw(...a) },
}))
jest.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdminClient: () => ({ auth: { admin: { updateUserById: mockUpdateUserById } } }),
}))
jest.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { signInWithPassword: mockSignIn, signOut: mockSignOut } }),
}))

const post = (body: unknown) =>
  POST(new Request('http://x/api/account/password', { method: 'POST', body: JSON.stringify(body) }))

beforeEach(() => {
  jest.clearAllMocks()
  mockRateOk = true
  mockGetUser.mockResolvedValue({ id: '00000000-0000-0000-0000-000000000001', email: 'u@x.y' })
  mockRequireAal2.mockResolvedValue(null)
  mockQueryRaw.mockResolvedValue([{ has: true }])
  mockSignIn.mockResolvedValue({
    data: { session: { access_token: 't' }, user: { id: '00000000-0000-0000-0000-000000000001' } },
    error: null,
  })
  mockAal.mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal1' }, error: null })
  mockRequireFresh.mockResolvedValue(null)
  mockSignOut.mockResolvedValue({ error: null })
  mockUpdateUserById.mockResolvedValue({ error: null })
})

test('미인증 401', async () => {
  mockGetUser.mockResolvedValue(null)
  expect((await post({ newPassword: 'newpass123' })).status).toBe(401)
  expect((await GET()).status).toBe(401)
})

test('GET 은 비밀번호 보유 여부만 준다', async () => {
  mockQueryRaw.mockResolvedValue([{ has: false }])
  expect(await (await GET()).json()).toEqual({ hasPassword: false })
})

test('짧은 새 비밀번호 400', async () => {
  expect((await post({ currentPassword: 'a', newPassword: 'short' })).status).toBe(400)
  expect(mockUpdateUserById).not.toHaveBeenCalled()
})

test('2단계 인증 필수 계정은 비밀번호 확인 전에 MFA 응답', async () => {
  const mfa = new Response('{}', { status: 403 })
  mockRequireAal2.mockResolvedValue(mfa)
  expect(await post({ currentPassword: 'old', newPassword: 'newpass123' })).toBe(mfa)
  expect(mockSignIn).not.toHaveBeenCalled()
})

test('레이트 리밋 429', async () => {
  mockRateOk = false
  expect((await post({ currentPassword: 'old', newPassword: 'newpass123' })).status).toBe(429)
})

test('비밀번호 있는 계정은 현재 비밀번호 필수', async () => {
  expect((await post({ newPassword: 'newpass123' })).status).toBe(400)
  expect(mockUpdateUserById).not.toHaveBeenCalled()
})

test('현재 비밀번호가 틀리면 400, 변경 안 함', async () => {
  mockSignIn.mockResolvedValue({
    data: { session: null },
    error: { status: 400, code: 'invalid_credentials' },
  })
  const res = await post({ currentPassword: 'wrong', newPassword: 'newpass123' })
  expect(res.status).toBe(400)
  expect((await res.json()).message).toBe('현재 비밀번호가 맞지 않습니다')
  expect(mockUpdateUserById).not.toHaveBeenCalled()
})

test('공급자 레이트 리밋은 틀림과 구분해 429', async () => {
  mockSignIn.mockResolvedValue({ data: { session: null }, error: { status: 429 } })
  expect((await post({ currentPassword: 'old', newPassword: 'newpass123' })).status).toBe(429)
})

test('맞으면 확인용 세션을 폐기하고 관리자 API 로 변경', async () => {
  const res = await post({ currentPassword: 'old', newPassword: 'newpass123' })
  expect(res.status).toBe(200)
  expect(mockSignOut).toHaveBeenCalledWith({ scope: 'local' })
  expect(mockUpdateUserById).toHaveBeenCalledWith('00000000-0000-0000-0000-000000000001', {
    password: 'newpass123',
    user_metadata: { password_set: true },
  })
})

test('비밀번호 없는 계정은 현재 비밀번호 없이 설정', async () => {
  mockQueryRaw.mockResolvedValue([{ has: false }])
  expect((await post({ newPassword: 'newpass123' })).status).toBe(200)
  expect(mockSignIn).not.toHaveBeenCalled()
})

test('비밀번호 없는 계정에 인증 앱이 있으면 코드 인증 요구', async () => {
  mockQueryRaw.mockResolvedValue([{ has: false }])
  mockAal.mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal2' }, error: null })
  const mfa = new Response('{}', { status: 403 })
  mockRequireFresh.mockResolvedValue(mfa)
  expect(await post({ newPassword: 'newpass123' })).toBe(mfa)
  expect(mockUpdateUserById).not.toHaveBeenCalled()
})

test('확인용 로그인이 다른 계정이면 변경하지 않는다', async () => {
  mockSignIn.mockResolvedValue({
    data: { session: { access_token: 't' }, user: { id: 'other' } },
    error: null,
  })
  expect((await post({ currentPassword: 'old', newPassword: 'newpass123' })).status).toBe(503)
  expect(mockSignOut).toHaveBeenCalledWith({ scope: 'local' })
  expect(mockUpdateUserById).not.toHaveBeenCalled()
})

test('초대 임의 비밀번호(pending)는 현재 비밀번호 없이 설정하고 표시를 지운다', async () => {
  mockQueryRaw.mockResolvedValue([{ has: true, pending: true }])
  expect((await post({ newPassword: 'newpass123' })).status).toBe(200)
  expect(mockSignIn).not.toHaveBeenCalled()
  expect(mockUpdateUserById).toHaveBeenCalledWith('00000000-0000-0000-0000-000000000001', {
    password: 'newpass123',
    user_metadata: { password_set: true },
    app_metadata: { password_pending: null },
  })
})

test('pending 이면 GET 은 hasPassword false', async () => {
  mockQueryRaw.mockResolvedValue([{ has: true, pending: true }])
  expect(await (await GET()).json()).toEqual({ hasPassword: false })
})

test('pending 계정도 인증 앱이 있으면 코드 인증 요구', async () => {
  mockQueryRaw.mockResolvedValue([{ has: true, pending: true }])
  mockAal.mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal2' }, error: null })
  const mfa = new Response('{}', { status: 403 })
  mockRequireFresh.mockResolvedValue(mfa)
  expect(await post({ newPassword: 'newpass123' })).toBe(mfa)
  expect(mockUpdateUserById).not.toHaveBeenCalled()
})
