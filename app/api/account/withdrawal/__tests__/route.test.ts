/** @jest-environment node */
import { NextResponse } from 'next/server'
import { getUser } from '@/hooks/use-user'
import { requireAal2 } from '@/lib/auth/mfa'
import { createClient } from '@/lib/supabase/server'
import { sendEmail } from '@/lib/email/send'
import { requestWithdrawal, WithdrawalError } from '@/lib/account/withdrawal'
import { POST } from '../route'

jest.mock('@/hooks/use-user', () => ({ getUser: jest.fn() }))
jest.mock('@/lib/auth/mfa', () => ({ requireAal2: jest.fn() }))
jest.mock('@/lib/supabase/server', () => ({ createClient: jest.fn() }))
jest.mock('@/lib/email/send', () => ({ sendEmail: jest.fn() }))
jest.mock('@/lib/account/withdrawal', () => {
  const actual = jest.requireActual('@/lib/account/withdrawal')
  return {
    ...actual,
    checkWithdrawable: jest.fn(),
    requestWithdrawal: jest.fn(),
  }
})
// 실제 withdrawal 모듈이 끌어오는 DB·Supabase 의존은 로드만 되게 막는다.
jest.mock('@/lib/prisma', () => ({ prisma: {} }))
jest.mock('@/lib/supabase/admin', () => ({ getSupabaseAdminClient: jest.fn() }))
jest.mock('@/lib/admin/auth', () => ({ writeAuditLog: jest.fn() }))
jest.mock('@/lib/billing/purge-lock', () => ({ lockSpacePurge: jest.fn() }))

const signOut = jest.fn()
const post = (body: unknown) =>
  POST(
    new Request('https://t/api/account/withdrawal', {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  )

beforeEach(() => {
  jest.clearAllMocks()
  process.env.ACCOUNT_WITHDRAWAL_ENABLED = '1'
  jest.mocked(getUser).mockResolvedValue({ id: 'u1' } as never)
  jest.mocked(requireAal2).mockResolvedValue(null as never)
  signOut.mockResolvedValue({})
  jest.mocked(createClient).mockResolvedValue({ auth: { signOut } } as never)
  jest.mocked(sendEmail).mockResolvedValue(true as never)
  jest.mocked(requestWithdrawal).mockResolvedValue({
    email: 'a@b.c',
    deleteSpaces: [{ id: 's1', name: 'x' }],
    withdrawnAt: new Date(),
    purgeEligibleAt: new Date('2027-01-14T00:00:00Z'),
    authSynced: true,
  } as never)
})
afterAll(() => {
  delete process.env.ACCOUNT_WITHDRAWAL_ENABLED
})

describe('POST /api/account/withdrawal', () => {
  it('로그인하지 않았으면 401', async () => {
    jest.mocked(getUser).mockResolvedValue(null as never)
    expect((await post({ confirm: '탈퇴' })).status).toBe(401)
    expect(requestWithdrawal).not.toHaveBeenCalled()
  })

  it('ACCOUNT_WITHDRAWAL_ENABLED 가 꺼져 있으면 403', async () => {
    delete process.env.ACCOUNT_WITHDRAWAL_ENABLED
    expect((await post({ confirm: '탈퇴' })).status).toBe(403)
    expect(requestWithdrawal).not.toHaveBeenCalled()
  })

  it('2단계 인증 게이트 응답을 그대로 돌려주고 신청하지 않는다', async () => {
    jest
      .mocked(requireAal2)
      .mockResolvedValue(NextResponse.json({ code: 'MFA_REQUIRED' }, { status: 403 }) as never)
    const res = await post({ confirm: '탈퇴' })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ code: 'MFA_REQUIRED' })
    expect(requestWithdrawal).not.toHaveBeenCalled()
  })

  it('확인 문구가 다르면 400', async () => {
    expect((await post({ confirm: '취소' })).status).toBe(400)
    expect(requestWithdrawal).not.toHaveBeenCalled()
  })

  it('본문이 JSON 이 아니면 400', async () => {
    expect((await post('not json')).status).toBe(400)
  })

  it('허용되지 않는 사유 코드는 400', async () => {
    expect((await post({ confirm: '탈퇴', reason: 'BOGUS' })).status).toBe(400)
  })

  it('이미 신청한 계정이면 409', async () => {
    jest.mocked(requestWithdrawal).mockRejectedValue(new WithdrawalError('ALREADY'))
    expect((await post({ confirm: '탈퇴' })).status).toBe(409)
    expect(signOut).not.toHaveBeenCalled()
  })

  it('삭제 차단 사유가 있으면 409 와 reason·상세를 돌려준다', async () => {
    jest
      .mocked(requestWithdrawal)
      .mockRejectedValue(
        new WithdrawalError('BLOCKED', { reason: 'BILLING', blockingSpaces: [{ id: 's1' }] } as never)
      )
    const res = await post({ confirm: '탈퇴' })
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ reason: 'BILLING', blockingSpaces: [{ id: 's1' }] })
    expect(signOut).not.toHaveBeenCalled()
  })

  it('예상 못한 오류는 503', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    jest.mocked(requestWithdrawal).mockRejectedValue(new Error('boom'))
    expect((await post({ confirm: '탈퇴' })).status).toBe(503)
  })

  it('성공하면 사유를 넘겨 신청하고 전 기기 로그아웃 후 접수 메일을 보낸다', async () => {
    const res = await post({ confirm: '탈퇴', reason: 'PRICE' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, deletedSpaceCount: 1 })
    expect(requestWithdrawal).toHaveBeenCalledWith('u1', 'PRICE')
    expect(signOut).toHaveBeenCalledWith({ scope: 'global' })
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'a@b.c' }))
  })

  it('사유를 생략하면 null 로 신청한다', async () => {
    await post({ confirm: '탈퇴' })
    expect(requestWithdrawal).toHaveBeenCalledWith('u1', null)
  })

  it('접수 메일 발송이 실패해도 신청은 성공으로 응답한다', async () => {
    jest.mocked(sendEmail).mockRejectedValue(new Error('smtp'))
    expect((await post({ confirm: '탈퇴' })).status).toBe(200)
  })
})
