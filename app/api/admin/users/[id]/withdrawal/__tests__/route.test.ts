/** @jest-environment node */
import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAdminPermission } from '@/lib/admin/auth'
import {
  approveWithdrawalPurge,
  restoreWithdrawal,
  WithdrawalError,
} from '@/lib/account/withdrawal'
import { POST as approve } from '../approve/route'
import { POST as restore } from '../restore/route'

jest.mock('@/lib/admin/auth', () => ({ requireAdminPermission: jest.fn(), writeAuditLog: jest.fn() }))
jest.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: jest.fn() } } }))
jest.mock('@/lib/account/withdrawal', () => {
  const actual = jest.requireActual('@/lib/account/withdrawal')
  return { ...actual, approveWithdrawalPurge: jest.fn(), restoreWithdrawal: jest.fn() }
})
jest.mock('@/lib/supabase/admin', () => ({ getSupabaseAdminClient: jest.fn() }))
jest.mock('@/lib/billing/purge-lock', () => ({ lockSpacePurge: jest.fn() }))

const params = { params: Promise.resolve({ id: 'u1' }) }
const req = (body?: unknown) =>
  new Request('https://admin.test/x', { method: 'POST', body: JSON.stringify(body ?? {}) })

beforeEach(() => {
  jest.clearAllMocks()
  jest
    .mocked(requireAdminPermission)
    .mockResolvedValue({ ok: true, user: { id: 'op', email: 'o@x.com' } } as never)
  jest.mocked(prisma.user.findUnique).mockResolvedValue({ email: 'A@b.c' } as never)
  jest.mocked(approveWithdrawalPurge).mockResolvedValue({ status: 'DONE', soloSpaceIds: ['s1'] })
})

describe('POST withdrawal/restore', () => {
  it('USERS 권한이 없으면 가드 응답을 그대로 돌려주고 복구하지 않는다', async () => {
    jest.mocked(requireAdminPermission).mockResolvedValue({
      ok: false,
      response: NextResponse.json({ message: 'no' }, { status: 403 }),
    } as never)
    expect((await restore(req(), params)).status).toBe(403)
    expect(restoreWithdrawal).not.toHaveBeenCalled()
  })

  it('복구하면 운영자 id 로 호출하고 200', async () => {
    const res = await restore(req(), params)
    expect(res.status).toBe(200)
    expect(restoreWithdrawal).toHaveBeenCalledWith('u1', 'op')
  })

  it('유예 중인 계정이 아니면 409', async () => {
    jest.mocked(restoreWithdrawal).mockRejectedValue(new WithdrawalError('NOT_WITHDRAWN'))
    expect((await restore(req(), params)).status).toBe(409)
  })

  it('로그인 차단 해제에 실패하면 503', async () => {
    jest.mocked(restoreWithdrawal).mockRejectedValue(new WithdrawalError('AUTH'))
    expect((await restore(req(), params)).status).toBe(503)
  })
})

describe('POST withdrawal/approve', () => {
  it('USERS 권한이 없으면 가드 응답을 그대로 돌려준다', async () => {
    jest.mocked(requireAdminPermission).mockResolvedValue({
      ok: false,
      response: NextResponse.json({ message: 'no' }, { status: 403 }),
    } as never)
    expect((await approve(req({ email: 'a@b.c' }), params)).status).toBe(403)
    expect(approveWithdrawalPurge).not.toHaveBeenCalled()
  })

  it('대상 사용자가 없으면 404', async () => {
    jest.mocked(prisma.user.findUnique).mockResolvedValue(null as never)
    expect((await approve(req({ email: 'a@b.c' }), params)).status).toBe(404)
  })

  it('확인용 이메일이 다르면 400 이고 승인하지 않는다', async () => {
    expect((await approve(req({ email: 'x@y.z' }), params)).status).toBe(400)
    expect(approveWithdrawalPurge).not.toHaveBeenCalled()
  })

  it('이메일 확인은 대소문자·공백을 무시한다', async () => {
    expect((await approve(req({ email: '  a@B.c ' }), params)).status).toBe(200)
    expect(approveWithdrawalPurge).toHaveBeenCalledWith('u1', 'op')
  })

  it('30일 전이면(NOT_DUE) 409', async () => {
    jest.mocked(approveWithdrawalPurge).mockRejectedValue(new WithdrawalError('NOT_DUE'))
    expect((await approve(req({ email: 'a@b.c' }), params)).status).toBe(409)
  })

  it('NOT_DUE 외 오류는 그대로 던진다', async () => {
    jest.mocked(approveWithdrawalPurge).mockRejectedValue(new Error('boom'))
    await expect(approve(req({ email: 'a@b.c' }), params)).rejects.toThrow('boom')
  })

  it('삭제 재검사에 막히면(BLOCKED) 차단 사유별 상태코드로 매핑한다', async () => {
    jest
      .mocked(approveWithdrawalPurge)
      .mockResolvedValue({ status: 'BLOCKED', block: { reason: 'BILLING' } } as never)
    expect((await approve(req({ email: 'a@b.c' }), params)).status).toBe(409)
    jest
      .mocked(approveWithdrawalPurge)
      .mockResolvedValue({ status: 'BLOCKED', block: { reason: 'OPERATOR' } } as never)
    expect((await approve(req({ email: 'a@b.c' }), params)).status).toBe(400)
  })

  it('작업 진행 중(BUSY)이면 503', async () => {
    jest.mocked(approveWithdrawalPurge).mockResolvedValue({ status: 'BUSY' } as never)
    expect((await approve(req({ email: 'a@b.c' }), params)).status).toBe(503)
  })

  it('성공하면 삭제된 공간 id 를 돌려준다', async () => {
    const res = await approve(req({ email: 'a@b.c' }), params)
    expect(await res.json()).toEqual({ ok: true, deletedSpaceIds: ['s1'], cleanupPending: null })
  })
})
