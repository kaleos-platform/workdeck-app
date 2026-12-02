/** @jest-environment node */
import { prisma } from '@/lib/prisma'
import { getSupabaseAdminClient } from '@/lib/supabase/admin'
import { createVerifiedAuthUser, emailSignupState, isEmailJoined } from '../lead-auth-user'

jest.mock('server-only', () => ({}))
jest.mock('@/lib/prisma', () => ({
  prisma: { user: { findFirst: jest.fn() }, $queryRaw: jest.fn() },
}))
jest.mock('@/lib/supabase/admin', () => ({ getSupabaseAdminClient: jest.fn() }))

const createUser = jest.fn()
beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getSupabaseAdminClient).mockReturnValue({ auth: { admin: { createUser } } } as never)
})
const input = { email: 'a@b.com', password: 'Password1!', userMetadata: {} }

describe('createVerifiedAuthUser 오류 코드 매핑', () => {
  it.each([
    ['email_exists', 'EMAIL_EXISTS'],
    ['user_already_exists', 'EMAIL_EXISTS'],
    ['weak_password', 'WEAK_PASSWORD'],
    ['unexpected_failure', 'FAILED'],
  ])('%s → %s', async (errCode, expected) => {
    createUser.mockResolvedValue({ data: { user: null }, error: { code: errCode } })
    expect(await createVerifiedAuthUser(input)).toEqual({ ok: false, code: expected })
  })
  it('코드 없는 오류·빈 사용자는 FAILED, 성공은 id 와 email_confirm:true', async () => {
    createUser.mockResolvedValue({ data: { user: null }, error: null })
    expect(await createVerifiedAuthUser(input)).toEqual({ ok: false, code: 'FAILED' })
    createUser.mockResolvedValue({ data: { user: { id: 'u1' } }, error: null })
    expect(await createVerifiedAuthUser(input)).toEqual({ ok: true, id: 'u1' })
    expect(createUser).toHaveBeenLastCalledWith(expect.objectContaining({ email_confirm: true }))
  })
})

describe('emailSignupState', () => {
  it('Prisma User 가 있으면 auth 조회 없이 JOINED', async () => {
    jest.mocked(prisma.user.findFirst).mockResolvedValue({ id: 'u' } as never)
    expect(await emailSignupState('A@b.com')).toBe('JOINED')
    expect(prisma.$queryRaw).not.toHaveBeenCalled()
  })
  it('auth 조회는 1회: 확인됨 JOINED·미확인 UNCONFIRMED·없음 NONE', async () => {
    jest.mocked(prisma.user.findFirst).mockResolvedValue(null)
    jest.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ id: 'a', confirmed: true }])
    expect(await emailSignupState('a@b.com')).toBe('JOINED')
    jest.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ id: 'a', confirmed: false }])
    expect(await emailSignupState('a@b.com')).toBe('UNCONFIRMED')
    jest.mocked(prisma.$queryRaw).mockResolvedValueOnce([])
    expect(await emailSignupState('a@b.com')).toBe('NONE')
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(3)
    jest.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ id: 'a', confirmed: false }])
    expect(await isEmailJoined('a@b.com')).toBe(false)
  })
})
