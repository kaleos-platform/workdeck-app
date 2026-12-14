/** @jest-environment node */
import { DELETE } from '../route'
import { prisma } from '@/lib/prisma'
import { requireAdminPermission, writeAuditLog } from '@/lib/admin/auth'
import {
  checkUserDeletable,
  createDeletionJob,
  executeUserDeletion,
} from '@/lib/account/delete-user'

jest.mock('@/lib/admin/auth', () => ({
  requireAdminPermission: jest.fn(),
  writeAuditLog: jest.fn(),
}))
jest.mock('@/lib/admin/mfa-status', () => ({ getVerifiedTotpUserIds: jest.fn() }))
jest.mock('@/lib/supabase/admin', () => ({ getSupabaseAdminClient: jest.fn() }))
jest.mock('@/lib/account/delete-user', () => ({
  checkUserDeletable: jest.fn(),
  createDeletionJob: jest.fn(),
  executeUserDeletion: jest.fn(),
}))
jest.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: jest.fn() } } }))

const call = (id = 'u1') =>
  DELETE(new Request(`https://admin.test/api/admin/users/${id}`, { method: 'DELETE' }), {
    params: Promise.resolve({ id }),
  })

beforeEach(() => {
  jest.clearAllMocks()
  jest
    .mocked(requireAdminPermission)
    .mockResolvedValue({ ok: true, user: { id: 'op', email: 'o@x.com' } } as never)
  jest.mocked(prisma.user.findUnique).mockResolvedValue({ email: 'a@b.c' } as never)
  jest.mocked(checkUserDeletable).mockResolvedValue({ ok: true, soloSpaces: [] })
  jest.mocked(createDeletionJob).mockResolvedValue({ id: 'j1' })
  jest.mocked(executeUserDeletion).mockResolvedValue({ status: 'DONE', soloSpaceIds: ['s1'] })
})

it('USERS 권한으로 작업을 만들어 실행하고, 완료 뒤 감사 로그', async () => {
  const res = await call()
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ ok: true, deletedSpaceIds: ['s1'] })
  expect(requireAdminPermission).toHaveBeenCalledWith('USERS')
  expect(createDeletionJob).toHaveBeenCalledWith('u1', 'op', 'ADMIN_DELETE')
  expect(writeAuditLog).toHaveBeenCalledWith('op', 'user.delete', 'user', 'u1', {
    email: 'a@b.c',
    deletedSpaceIds: ['s1'],
    jobId: 'j1',
  })
})

it('본인 계정은 삭제 불가', async () => {
  expect((await call('op')).status).toBe(400)
  expect(createDeletionJob).not.toHaveBeenCalled()
})

it('사전 판정에 막히면 작업을 만들지 않고 상세를 돌려준다', async () => {
  jest.mocked(checkUserDeletable).mockResolvedValue({
    ok: false,
    reason: 'SOLE_OWNER',
    blockingSpaces: [{ id: 's', name: 'S' }],
  })
  const res = await call()
  expect(res.status).toBe(400)
  expect(await res.json()).toMatchObject({ blockingSpaces: [{ id: 's', name: 'S' }] })
  expect(createDeletionJob).not.toHaveBeenCalled()
})

it('실행 직전 결제 상태로 막히면 409 + blockingSpaces, 감사 로그 없음', async () => {
  jest.mocked(executeUserDeletion).mockResolvedValue({
    status: 'BLOCKED',
    block: { reason: 'BILLING', blockingSpaces: [{ id: 's1', name: 'S1' }] },
  })
  const res = await call()
  expect(res.status).toBe(409)
  expect(await res.json()).toMatchObject({ blockingSpaces: [{ id: 's1', name: 'S1' }] })
  expect(writeAuditLog).not.toHaveBeenCalled()
})

it('DB 삭제 뒤 파일·Auth 정리가 남으면 성공 응답 + cleanupPending', async () => {
  jest
    .mocked(executeUserDeletion)
    .mockResolvedValue({ status: 'PENDING', stage: 'FILES_DONE', soloSpaceIds: ['s1'] })
  const res = await call()
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({ ok: true, cleanupPending: 'FILES_DONE' })
  expect(writeAuditLog).toHaveBeenCalled()
})

it('DB 단계 전에 실패하면 503 (cron 재시도), 감사 로그 없음', async () => {
  jest
    .mocked(executeUserDeletion)
    .mockResolvedValue({ status: 'PENDING', stage: 'APPROVED', soloSpaceIds: [] })
  expect((await call()).status).toBe(503)
  expect(writeAuditLog).not.toHaveBeenCalled()
})
