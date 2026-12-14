/** @jest-environment node */
jest.mock('@/lib/admin/auth', () => ({
  requireAdminPermission: jest.fn(),
  writeAuditLog: jest.fn(),
}))
jest.mock('@/lib/auth/mfa', () => ({ requireRecentAal2: jest.fn() }))
jest.mock('@/lib/email/send', () => ({ sendEmail: jest.fn() }))
jest.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: jest.fn() } } }))
const listFactors = jest.fn()
const deleteFactor = jest.fn()
jest.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdminClient: () => ({ auth: { admin: { mfa: { listFactors, deleteFactor } } } }),
}))

import { requireAdminPermission, writeAuditLog } from '@/lib/admin/auth'
import { requireRecentAal2 } from '@/lib/auth/mfa'
import { sendEmail } from '@/lib/email/send'
import { prisma } from '@/lib/prisma'
import { POST } from '../route'

const findUnique = (prisma as unknown as { user: { findUnique: jest.Mock } }).user.findUnique
const BODY = { reason: '인증 앱 분실', evidence: '문의 #12 이메일 회신 확인' }
const call = (body: unknown = BODY, id = 'u-2') =>
  POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }), {
    params: Promise.resolve({ id }),
  })

beforeEach(() => {
  jest.resetAllMocks()
  ;(requireAdminPermission as jest.Mock).mockResolvedValue({ ok: true, user: { id: 'op-1' } })
  ;(requireRecentAal2 as jest.Mock).mockResolvedValue(null)
  findUnique.mockResolvedValue({ id: 'u-2', email: 'a@b.c', platformRole: 'USER' })
  listFactors.mockResolvedValue({ data: { factors: [{ id: 'f1' }, { id: 'f2' }] }, error: null })
  deleteFactor.mockResolvedValue({ error: null })
  ;(writeAuditLog as jest.Mock).mockResolvedValue(undefined)
  ;(sendEmail as jest.Mock).mockResolvedValue(true)
})

it('권한이 없으면 그 응답을 그대로 돌려준다', async () => {
  ;(requireAdminPermission as jest.Mock).mockResolvedValue({
    ok: false,
    response: new Response(null, { status: 403 }),
  })
  expect((await call()).status).toBe(403)
  expect(requireAdminPermission).toHaveBeenCalledWith('USERS')
  expect(deleteFactor).not.toHaveBeenCalled()
})

it('aal2 가 오래됐으면 403 MFA_REQUIRED', async () => {
  ;(requireRecentAal2 as jest.Mock).mockResolvedValue(
    Response.json({ code: 'MFA_REQUIRED' }, { status: 403 })
  )
  const res = await call()
  expect(res.status).toBe(403)
  expect((await res.json()).code).toBe('MFA_REQUIRED')
  expect(requireRecentAal2).toHaveBeenCalledWith(15 * 60)
  expect(deleteFactor).not.toHaveBeenCalled()
})

it('대상이 없으면 404', async () => {
  findUnique.mockResolvedValue(null)
  expect((await call()).status).toBe(404)
})

it('본인은 400', async () => {
  expect((await call(BODY, 'op-1')).status).toBe(400)
  expect(deleteFactor).not.toHaveBeenCalled()
})

it('운영자 대상은 400', async () => {
  findUnique.mockResolvedValue({ id: 'u-2', email: 'a@b.c', platformRole: 'OPERATOR' })
  expect((await call()).status).toBe(400)
  expect(deleteFactor).not.toHaveBeenCalled()
})

it('본문 누락·짧은 값은 422', async () => {
  expect((await call({})).status).toBe(422)
  expect((await call({ reason: '인증 앱 분실' })).status).toBe(422)
  expect((await call({ reason: '인증 앱 분실', evidence: '  a ' })).status).toBe(422)
  expect(deleteFactor).not.toHaveBeenCalled()
})

it('factor 2개 삭제: start→삭제→메일→done 순서와 감사 payload', async () => {
  const order: string[] = []
  ;(writeAuditLog as jest.Mock).mockImplementation(async (_o, action) => void order.push(action))
  deleteFactor.mockImplementation(async () => (order.push('delete'), { error: null }))
  ;(sendEmail as jest.Mock).mockImplementation(async () => (order.push('mail'), true))

  const res = await call()
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ ok: true, deleted: 2, failed: 0, notified: true })
  expect(order).toEqual([
    'user.mfa.reset.start',
    'delete',
    'delete',
    'mail',
    'user.mfa.reset.done',
  ])
  expect(deleteFactor).toHaveBeenCalledWith({ id: 'f1', userId: 'u-2' })
  const calls = (writeAuditLog as jest.Mock).mock.calls
  expect(calls[0]).toEqual([
    'op-1',
    'user.mfa.reset.start',
    'user',
    'u-2',
    { email: 'a@b.c', ...BODY, factorCount: 2 },
  ])
  expect(calls[1][4]).toEqual({ email: 'a@b.c', deleted: 2, failed: 0, notified: true })
  const mail = (sendEmail as jest.Mock).mock.calls[0][0]
  expect(mail.to).toBe('a@b.c')
  expect(mail.subject).toBe('[워크덱] 2단계 인증 앱이 초기화되었습니다')
})

it('deleteFactor 일부 실패면 502 이고 done 도 기록된다', async () => {
  deleteFactor
    .mockResolvedValueOnce({ error: null })
    .mockResolvedValueOnce({ error: { message: 'x' } })
  const res = await call()
  expect(res.status).toBe(502)
  expect(await res.json()).toEqual({ deleted: 1, failed: 1, notified: true })
  const calls = (writeAuditLog as jest.Mock).mock.calls
  expect(calls[1][1]).toBe('user.mfa.reset.done')
  expect(calls[1][4]).toMatchObject({ deleted: 1, failed: 1 })
})

it('start 감사가 실패하면 삭제하지 않는다', async () => {
  ;(writeAuditLog as jest.Mock).mockRejectedValue(new Error('audit fail'))
  await expect(call()).rejects.toThrow('audit fail')
  expect(deleteFactor).not.toHaveBeenCalled()
})

it('done 감사가 실패해도 실제 결과(200)를 돌려준다', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  ;(writeAuditLog as jest.Mock)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('audit fail'))
  const res = await call()
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({ ok: true, deleted: 2 })
})

it('listFactors 실패는 502', async () => {
  listFactors.mockResolvedValue({ data: null, error: { message: 'x' } })
  expect((await call()).status).toBe(502)
  expect(writeAuditLog).not.toHaveBeenCalled()
})

it('factor 0개면 200, 감사는 남고 메일은 없다', async () => {
  listFactors.mockResolvedValue({ data: { factors: [] }, error: null })
  const res = await call()
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ ok: true, deleted: 0, failed: 0, notified: false })
  expect(writeAuditLog).toHaveBeenCalledTimes(2)
  expect(sendEmail).not.toHaveBeenCalled()
})

it('메일 실패(throw)여도 200 notified:false', async () => {
  ;(sendEmail as jest.Mock).mockRejectedValue(new Error('resend 500'))
  const res = await call()
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({ deleted: 2, notified: false })
})
