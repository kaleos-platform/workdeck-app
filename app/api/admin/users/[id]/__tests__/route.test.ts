/** @jest-environment node */
import { DELETE } from '../route'
import { prisma } from '@/lib/prisma'
import { requireAdminPermission, writeAuditLog } from '@/lib/admin/auth'
import { removeFeedbackFiles } from '@/lib/feedback/storage'

jest.mock('@/lib/admin/auth', () => ({
  requireAdminPermission: jest.fn(),
  writeAuditLog: jest.fn(),
}))
jest.mock('@/lib/admin/mfa-status', () => ({ getVerifiedTotpUserIds: jest.fn() }))
jest.mock('@/lib/feedback/storage', () => ({ removeFeedbackFiles: jest.fn() }))
jest.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdminClient: () => ({
    auth: { admin: { deleteUser: jest.fn().mockResolvedValue({ error: null }) } },
  }),
}))
jest.mock('@/lib/prisma', () => {
  const p = {
    user: { findUnique: jest.fn(), delete: jest.fn() },
    spaceMember: { findMany: jest.fn(), count: jest.fn() },
    reorderPlan: { findMany: jest.fn() },
    hiringPostingPosition: { deleteMany: jest.fn() },
    space: { deleteMany: jest.fn(), findUnique: jest.fn() },
    userFeedbackAttachment: { findMany: jest.fn() },
    feedbackFileDeletion: { create: jest.fn(), delete: jest.fn() },
    billingCharge: { findFirst: jest.fn(), updateMany: jest.fn() },
    spaceSubscription: { findFirst: jest.fn() },
    deckDataPurge: { findFirst: jest.fn() },
    $executeRaw: jest.fn(),
    $transaction: jest.fn(),
  }
  p.$transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(p))
  return { prisma: p }
})

const call = () =>
  DELETE(new Request('https://admin.test/api/admin/users/u1', { method: 'DELETE' }), {
    params: Promise.resolve({ id: 'u1' }),
  })

beforeEach(() => {
  jest.clearAllMocks()
  jest
    .mocked(requireAdminPermission)
    .mockResolvedValue({ ok: true, user: { id: 'op', email: 'o@x.com' } } as never)
  jest
    .mocked(prisma.user.findUnique)
    .mockResolvedValue({ id: 'u1', email: 'a@b.c', platformRole: 'USER' } as never)
  jest.mocked(prisma.spaceMember.findMany).mockResolvedValue([])
  jest.mocked(prisma.reorderPlan.findMany).mockResolvedValue([])
  jest.mocked(prisma.userFeedbackAttachment.findMany).mockResolvedValue([])
  jest.mocked(prisma.feedbackFileDeletion.create).mockResolvedValue({ id: 'L1' } as never)
  jest.mocked(prisma.billingCharge.findFirst).mockResolvedValue(null)
  jest.mocked(prisma.spaceSubscription.findFirst).mockResolvedValue(null)
  jest.mocked(prisma.deckDataPurge.findFirst).mockResolvedValue(null)
  jest.mocked(prisma.spaceMember.count).mockResolvedValue(1)
  jest.mocked(prisma.space.findUnique).mockResolvedValue({ name: '혼자 쓰는 공간' } as never)
})

const soloSpace = () =>
  jest
    .mocked(prisma.spaceMember.findMany)
    .mockResolvedValue([
      { role: 'OWNER', space: { id: 's1', name: '혼자 쓰는 공간', _count: { members: 1 } } },
    ] as never)

it('첨부 조회 전에 User·UserFeedback 행을 먼저 잠근다', async () => {
  await call()
  const raw = jest.mocked(prisma.$executeRaw).mock
  expect(raw.calls).toHaveLength(2)
  expect((raw.calls[0][0] as unknown as string[]).join('?')).toContain('"User"')
  expect((raw.calls[1][0] as unknown as string[]).join('?')).toContain('"UserFeedback"')
  const find = jest.mocked(prisma.userFeedbackAttachment.findMany).mock.invocationCallOrder[0]
  expect(raw.invocationCallOrder[1]).toBeLessThan(find)
  expect(requireAdminPermission).toHaveBeenCalledWith('USERS')
})
it('미삭제 첨부가 없으면 원장을 만들지 않는다', async () => {
  expect((await call()).status).toBe(200)
  expect(prisma.feedbackFileDeletion.create).not.toHaveBeenCalled()
  expect(removeFeedbackFiles).not.toHaveBeenCalled()
})
it('첨부가 있으면 user.delete 전에 원장을 만들고 commit 후 삭제·원장 제거', async () => {
  jest.mocked(prisma.userFeedbackAttachment.findMany).mockResolvedValue([
    { path: 'p/1', sizeBytes: 10 },
    { path: 'p/2', sizeBytes: 20 },
  ] as never)
  jest.mocked(removeFeedbackFiles).mockResolvedValue({ removed: ['p/1', 'p/2'], failed: [] })
  expect((await call()).status).toBe(200)
  expect(prisma.userFeedbackAttachment.findMany).toHaveBeenCalledWith({
    where: { feedback: { userId: 'u1' }, deletedAt: null },
    select: { path: true, sizeBytes: true },
  })
  expect(prisma.feedbackFileDeletion.create).toHaveBeenCalledWith({
    data: { paths: ['p/1', 'p/2'], bytes: 30 },
  })
  expect(jest.mocked(prisma.feedbackFileDeletion.create).mock.invocationCallOrder[0]).toBeLessThan(
    jest.mocked(prisma.user.delete).mock.invocationCallOrder[0]
  )
  expect(prisma.feedbackFileDeletion.delete).toHaveBeenCalledWith({ where: { id: 'L1' } })
  expect(writeAuditLog).toHaveBeenCalled()
})
it('파일 삭제 실패해도 탈퇴는 성공하고 원장은 남는다', async () => {
  jest
    .mocked(prisma.userFeedbackAttachment.findMany)
    .mockResolvedValue([{ path: 'p/1', sizeBytes: 10 }] as never)
  jest.mocked(removeFeedbackFiles).mockResolvedValue({ removed: [], failed: ['p/1'] })
  expect((await call()).status).toBe(200)
  expect(prisma.feedbackFileDeletion.delete).not.toHaveBeenCalled()
})
it('removeFeedbackFiles가 throw해도 탈퇴는 성공', async () => {
  jest
    .mocked(prisma.userFeedbackAttachment.findMany)
    .mockResolvedValue([{ path: 'p/1', sizeBytes: 10 }] as never)
  jest.mocked(removeFeedbackFiles).mockRejectedValue(new Error('x'))
  expect((await call()).status).toBe(200)
  expect(prisma.feedbackFileDeletion.delete).not.toHaveBeenCalled()
})
it('solo Space 결제 기록은 Space 삭제 전에 식별 스냅샷을 남긴다', async () => {
  soloSpace()
  expect((await call()).status).toBe(200)
  expect(prisma.billingCharge.updateMany).toHaveBeenCalledWith({
    where: { spaceId: 's1' },
    data: {
      detachedAt: expect.any(Date),
      spaceNameSnapshot: '혼자 쓰는 공간',
      ownerEmailAtDetach: 'a@b.c',
    },
  })
  expect(jest.mocked(prisma.billingCharge.updateMany).mock.invocationCallOrder[0]).toBeLessThan(
    jest.mocked(prisma.space.deleteMany).mock.invocationCallOrder[0]
  )
})
it.each([
  [
    '처리 중 결제가',
    () => jest.mocked(prisma.billingCharge.findFirst).mockResolvedValue({ id: 'c1' } as never),
  ],
  [
    '유료 구독이',
    () => jest.mocked(prisma.spaceSubscription.findFirst).mockResolvedValue({ id: 'sub' } as never),
  ],
  [
    '데이터 파기 실행이',
    () => jest.mocked(prisma.deckDataPurge.findFirst).mockResolvedValue({ id: 'p' } as never),
  ],
])('solo Space 에 %s 있으면 409 로 막고 아무것도 지우지 않는다', async (_label, arrange) => {
  soloSpace()
  arrange()
  const res = await call()
  expect(res.status).toBe(409)
  expect(await res.json()).toMatchObject({ blockingSpaces: [{ id: 's1', name: '혼자 쓰는 공간' }] })
  expect(prisma.billingCharge.updateMany).not.toHaveBeenCalled()
  expect(prisma.space.deleteMany).not.toHaveBeenCalled()
  expect(prisma.user.delete).not.toHaveBeenCalled()
})
it('잠근 뒤 멤버가 늘었으면(초대 수락) Space 를 지우지 않고 409', async () => {
  soloSpace()
  jest.mocked(prisma.spaceMember.count).mockResolvedValue(2)
  expect((await call()).status).toBe(409)
  expect(prisma.space.deleteMany).not.toHaveBeenCalled()
  expect(prisma.user.delete).not.toHaveBeenCalled()
})
it('스냅샷 이름은 잠근 뒤 다시 읽은 Space 이름', async () => {
  soloSpace()
  jest.mocked(prisma.space.findUnique).mockResolvedValue({ name: '바뀐 이름' } as never)
  expect((await call()).status).toBe(200)
  expect(prisma.billingCharge.updateMany).toHaveBeenCalledWith(
    expect.objectContaining({ data: expect.objectContaining({ spaceNameSnapshot: '바뀐 이름' }) })
  )
})
