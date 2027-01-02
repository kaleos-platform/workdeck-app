/** @jest-environment node */
import { prisma } from '@/lib/prisma'
import { sweepSpaceFiles } from '@/lib/hiring/purge'
import { listCleanupFiles } from '@/lib/hiring/cleanup-storage'
import { writeAuditLog } from '@/lib/admin/auth'
import { reserveSecondSweep, sweepCompanyFiles } from '@/lib/company-admin/purge'
import { checkUserDeletable, executeUserDeletion, processDeletionJobs } from '../delete-user'

const deleteUser = jest.fn()
jest.mock('@/lib/hiring/purge', () => ({ sweepSpaceFiles: jest.fn() }))
jest.mock('@/lib/hiring/cleanup-storage', () => ({ listCleanupFiles: jest.fn() }))
jest.mock('@/lib/company-admin/purge', () => ({
  reserveSecondSweep: jest.fn(),
  sweepCompanyFiles: jest.fn(),
}))
const ledgerLive = jest.fn()
const drain = jest.fn()
jest.mock('@/lib/inquiry/attachments/ledger', () => ({
  ledgerLiveAttachments: (...a: unknown[]) => ledgerLive(...a),
  drainLedger: (...a: unknown[]) => drain(...a),
}))
jest.mock('@/lib/admin/auth', () => ({ writeAuditLog: jest.fn() }))
jest.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdminClient: () => ({ auth: { admin: { deleteUser } } }),
}))
jest.mock('@/lib/prisma', () => {
  const p = {
    user: { findUnique: jest.fn(), delete: jest.fn() },
    spaceMember: { findMany: jest.fn(), count: jest.fn() },
    reorderPlan: { findMany: jest.fn() },
    hiringPostingPosition: { deleteMany: jest.fn() },
    hiringMigrationRecord: { deleteMany: jest.fn() },
    space: { deleteMany: jest.fn() },
    billingCharge: { findFirst: jest.fn(), updateMany: jest.fn() },
    spaceSubscription: { findFirst: jest.fn() },
    deckDataPurge: { findFirst: jest.fn() },
    accountDeletionJob: {
      updateMany: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      findMany: jest.fn(),
    },
    $executeRaw: jest.fn(),
    $transaction: jest.fn(),
  }
  p.$transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(p))
  return { prisma: p }
})

const db = jest.mocked(prisma)
const job = (over: Record<string, unknown> = {}) =>
  ({
    id: 'j1',
    userId: 'u1',
    actorUserId: 'op',
    reason: 'ADMIN_DELETE',
    stage: 'APPROVED',
    soloSpaceIds: [],
    ...over,
  }) as never
const solo = (name = '혼자 쓰는 공간', members = 1) =>
  db.spaceMember.findMany.mockResolvedValue([
    { role: 'OWNER', space: { id: 's1-space-id', name, _count: { members } } },
  ] as never)
// 첫 updateMany 는 lease claim — 이후 단계 갱신은 lease 조건부
const stageUpdates = () =>
  db.accountDeletionJob.updateMany.mock.calls
    .slice(1)
    .map((c) => (c[0] as { data: { stage?: string } }).data)

beforeEach(() => {
  jest.clearAllMocks()
  db.user.findUnique.mockResolvedValue({ platformRole: 'USER', email: 'a@b.c' } as never)
  db.spaceMember.findMany.mockResolvedValue([])
  db.spaceMember.count.mockResolvedValue(0)
  db.reorderPlan.findMany.mockResolvedValue([])
  db.billingCharge.findFirst.mockResolvedValue(null)
  db.spaceSubscription.findFirst.mockResolvedValue(null)
  db.deckDataPurge.findFirst.mockResolvedValue(null)
  jest.mocked(listCleanupFiles).mockResolvedValue([])
  db.accountDeletionJob.updateMany.mockResolvedValue({ count: 1 })
  db.accountDeletionJob.findUniqueOrThrow.mockResolvedValue(job())
  jest.mocked(sweepSpaceFiles).mockResolvedValue(0)
  jest.mocked(sweepCompanyFiles).mockResolvedValue(0)
  deleteUser.mockResolvedValue({ error: null })
  ledgerLive.mockResolvedValue({ ledgerIds: [], paths: [] })
  drain.mockResolvedValue({ done: 0, failed: 0 })
})

describe('checkUserDeletable', () => {
  it('운영자·유일 OWNER·남는 Space 발주 계획을 막는다', async () => {
    db.user.findUnique.mockResolvedValueOnce({ platformRole: 'OPERATOR' } as never)
    expect(await checkUserDeletable('u1')).toMatchObject({ ok: false, reason: 'OPERATOR' })

    solo('공동', 2)
    expect(await checkUserDeletable('u1')).toMatchObject({
      reason: 'SOLE_OWNER',
      blockingSpaces: [{ id: 's1-space-id', name: '공동' }],
    })

    db.spaceMember.findMany.mockResolvedValue([])
    db.reorderPlan.findMany.mockResolvedValue([
      { id: 'r', spaceId: 'x', space: { name: 'X' } },
    ] as never)
    expect(await checkUserDeletable('u1')).toMatchObject({ reason: 'REORDER_PLAN' })
  })

  it('결제 판정은 billing 옵션일 때만 — 체험 예약은 유료로 보지 않는다', async () => {
    solo()
    db.spaceSubscription.findFirst.mockResolvedValue({ id: 'sub' } as never)
    expect(await checkUserDeletable('u1')).toMatchObject({ ok: true })
    expect(await checkUserDeletable('u1', prisma, { billing: true })).toMatchObject({
      reason: 'BILLING',
    })
    const where = (db.spaceSubscription.findFirst.mock.calls[0][0] as { where: unknown }).where
    expect(JSON.stringify(where)).toContain('"awaitingTrialEnd":false')
  })
})

describe('executeUserDeletion', () => {
  it('Space 삭제 직전 첨부를 원장으로 옮기고 커밋 뒤 drain, drain 실패는 삭제를 막지 않음', async () => {
    solo()
    ledgerLive.mockResolvedValue({ ledgerIds: ['L1'], paths: ['x'] })
    drain.mockRejectedValue(new Error('boom'))
    const r = await executeUserDeletion('j1')
    expect(r).toEqual({ status: 'DONE', soloSpaceIds: ['s1-space-id'] })
    expect(ledgerLive).toHaveBeenCalledWith(
      db,
      { spaceIds: ['s1-space-id'] },
      'delete',
      expect.any(Date)
    )
    expect(ledgerLive.mock.invocationCallOrder[0]).toBeLessThan(
      db.space.deleteMany.mock.invocationCallOrder[0]
    )
    expect(drain).toHaveBeenCalledWith(['L1'], expect.any(Date))
    expect(db.user.delete.mock.invocationCallOrder[0]).toBeLessThan(
      drain.mock.invocationCallOrder[0]
    )
  })

  it('DB 트랜잭션이 실패하면 drain 하지 않는다', async () => {
    solo()
    ledgerLive.mockResolvedValue({ ledgerIds: ['L1'], paths: ['x'] })
    db.user.delete.mockRejectedValueOnce(new Error('boom'))
    await executeUserDeletion('j1')
    expect(drain).not.toHaveBeenCalled()
  })

  it('끝까지 진행: DB 삭제(+감사 로그) → Auth 삭제 → 파일 sweep, 결제 기록 스냅샷은 Space 삭제 전', async () => {
    solo()
    const r = await executeUserDeletion('j1')
    expect(r).toEqual({ status: 'DONE', soloSpaceIds: ['s1-space-id'] })
    expect(db.billingCharge.updateMany).toHaveBeenCalledWith({
      where: { spaceId: 's1-space-id' },
      data: {
        detachedAt: expect.any(Date),
        spaceNameSnapshot: '혼자 쓰는 공간',
        ownerEmailAtDetach: 'a@b.c',
      },
    })
    const order = (m: jest.Mock) => m.mock.invocationCallOrder[0]
    expect(order(db.billingCharge.updateMany)).toBeLessThan(order(db.space.deleteMany))
    expect(order(db.hiringMigrationRecord.deleteMany)).toBeLessThan(order(db.space.deleteMany))
    expect(db.user.delete).toHaveBeenCalledWith({ where: { id: 'u1' } })
    expect(sweepSpaceFiles).toHaveBeenCalledWith('s1-space-id')
    expect(deleteUser).toHaveBeenCalledWith('u1')
    expect(deleteUser.mock.invocationCallOrder[0]).toBeLessThan(
      jest.mocked(sweepSpaceFiles).mock.invocationCallOrder[0]
    )
    expect(writeAuditLog).toHaveBeenCalledWith(
      'op',
      'user.delete',
      'user',
      'u1',
      { email: 'a@b.c', deletedSpaceIds: ['s1-space-id'], jobId: 'j1', reason: 'ADMIN_DELETE' },
      expect.anything()
    )
    // 모든 단계 갱신은 claim 한 lease 가 그대로일 때만
    const leases = db.accountDeletionJob.updateMany.mock.calls
      .slice(1)
      .map((c) => (c[0] as { where: { leaseUntil: Date } }).where.leaseUntil)
    expect(new Set(leases.map((d) => d.getTime())).size).toBe(1)
    expect(stageUpdates().map((d) => d.stage)).toEqual(['DB_DONE', 'AUTH_DONE', 'DONE'])
  })

  it('잠근 뒤 결제 상태에 걸리면 BLOCKED 로 끝내고 아무것도 지우지 않는다', async () => {
    solo()
    db.billingCharge.findFirst.mockResolvedValue({ id: 'c1' } as never)
    const r = await executeUserDeletion('j1')
    expect(r).toMatchObject({ status: 'BLOCKED', block: { reason: 'BILLING' } })
    expect(db.space.deleteMany).not.toHaveBeenCalled()
    expect(db.user.delete).not.toHaveBeenCalled()
    expect(stageUpdates()[0]).toMatchObject({ stage: 'BLOCKED', blockReason: 'BILLING' })
  })

  it('잠그기 전후로 solo 구성이 바뀌면(초대 수락) MEMBERSHIP_CHANGED', async () => {
    solo()
    db.spaceMember.findMany
      .mockResolvedValueOnce([
        { role: 'OWNER', space: { id: 's1-space-id', name: 'a', _count: { members: 1 } } },
      ] as never)
      .mockResolvedValueOnce([
        { role: 'MEMBER', space: { id: 's1-space-id', name: 'a', _count: { members: 2 } } },
      ] as never)
    const r = await executeUserDeletion('j1')
    expect(r).toMatchObject({ status: 'BLOCKED', block: { reason: 'MEMBERSHIP_CHANGED' } })
    expect(db.space.deleteMany).not.toHaveBeenCalled()
  })

  it('파일이 남으면 AUTH_DONE 유지·lease 해제(cron 재시도) — 로그인 계정은 이미 삭제', async () => {
    solo()
    jest.mocked(listCleanupFiles).mockResolvedValueOnce(['s1-space-id/a.pdf'])
    const r = await executeUserDeletion('j1')
    expect(r).toMatchObject({ status: 'PENDING', stage: 'AUTH_DONE' })
    expect(deleteUser).toHaveBeenCalled()
    expect(stageUpdates().at(-1)).toEqual({ leaseUntil: null, lastError: 'storage files remain' })
  })

  it('회사 서류함: Space 삭제와 함께 2차 sweep 을 예약하고, 파일이 남으면 완료하지 않는다', async () => {
    solo()
    jest.mocked(sweepCompanyFiles).mockResolvedValue(1)
    const result = await executeUserDeletion('j1')
    expect(reserveSecondSweep).toHaveBeenCalledWith(db, 's1-space-id', expect.any(Date))
    expect(jest.mocked(reserveSecondSweep).mock.invocationCallOrder[0]).toBeLessThan(
      db.space.deleteMany.mock.invocationCallOrder[0]
    )
    expect(sweepCompanyFiles).toHaveBeenCalledTimes(2)
    expect(result).toMatchObject({ status: 'PENDING', stage: 'AUTH_DONE' })
  })

  it('Auth 삭제 실패는 DB_DONE 유지·파일 단계로 안 감, 이미 없는 Auth 사용자(404)는 성공', async () => {
    db.accountDeletionJob.findUniqueOrThrow.mockResolvedValue(job({ stage: 'DB_DONE' }))
    deleteUser.mockResolvedValueOnce({ error: { status: 500 } })
    expect(await executeUserDeletion('j1')).toMatchObject({
      status: 'PENDING',
      stage: 'DB_DONE',
    })
    expect(sweepSpaceFiles).not.toHaveBeenCalled()
    deleteUser.mockResolvedValueOnce({ error: { status: 404 } })
    expect(await executeUserDeletion('j1')).toMatchObject({ status: 'DONE' })
  })

  it('다른 실행이 lease 를 잡고 있으면 아무것도 하지 않는다', async () => {
    db.accountDeletionJob.updateMany.mockResolvedValue({ count: 0 })
    expect(await executeUserDeletion('j1')).toEqual({ status: 'BUSY' })
    expect(db.$transaction).not.toHaveBeenCalled()
  })
})
