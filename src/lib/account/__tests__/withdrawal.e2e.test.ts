/** @jest-environment node */
/**
 * 회원 탈퇴 e2e(실 DB, dev 전용) — 신청 트랜잭션·ban 동기화·복구·30일 뒤 삭제 승인·
 * 체험 중복 방지 해시·미구독 데이터 파기 보류(owner_withdrawing) 를 실제로 확인한다.
 * Supabase Admin(updateUserById/deleteUser/storage)과 스토리지 sweep 은 mock.
 */
import { randomUUID } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { findTrialUsedElsewhere } from '@/lib/billing/entitlement'
import { runDeckDataPurge } from '@/lib/billing/data-purge'
import { customerEmailHash } from '../withdrawn'
import { createDeletionJob, processDeletionJobs } from '../delete-user'
import {
  approveWithdrawalPurge,
  checkWithdrawable,
  requestWithdrawal,
  restoreWithdrawal,
  retryPendingAuthBans,
  WithdrawalError,
} from '../withdrawal'

const updateUserById = jest.fn()
const deleteUser = jest.fn()
jest.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdminClient: () => ({
    auth: { admin: { updateUserById, deleteUser } },
    storage: {
      from: () => ({ list: async () => ({ data: [], error: null }), remove: async () => ({ error: null }) }),
    },
  }),
}))
jest.mock('@/lib/hiring/cleanup-storage', () => ({
  removeCleanupFiles: jest.fn(async () => undefined),
  listCleanupFiles: jest.fn(async () => []),
}))
jest.mock('@/lib/slack/send-notification', () => ({
  sendSystemNotification: jest.fn(async () => true),
}))
jest.mock('@/lib/email/send', () => ({
  ...jest.requireActual('@/lib/email/send'),
  sendEmail: jest.fn(async () => true),
}))

const DAY = 86_400_000
const DECK = 'recruiting'
const runId = randomUUID().slice(0, 8)
const cuidLike = () => `c${randomUUID().replaceAll('-', '').slice(0, 24)}`

const userIds: string[] = []
const spaceIds: string[] = []
const emails: string[] = []
const OPERATOR = 'e2e-operator'
let savedProduct: Awaited<ReturnType<typeof prisma.billingDeckProduct.findUnique>> = null
const savedKey = process.env.CUSTOMER_HMAC_KEY

async function makeUser(label: string, email?: string) {
  const id = randomUUID()
  const mail = email ?? `e2e-wd-${runId}-${label}-${id.slice(0, 6)}@example.test`
  userIds.push(id)
  emails.push(mail)
  await prisma.user.create({ data: { id, email: mail } })
  return { id, email: mail }
}

/** 소유자 1명 + 체험 이력 있는 공간(기본: 체험 진행 중) */
async function makeSolo(label: string, trialEndsAt: Date | null = new Date(Date.now() + 5 * DAY)) {
  const user = await makeUser(label)
  const id = cuidLike()
  spaceIds.push(id)
  await prisma.space.create({ data: { id, name: `[e2e-wd-${runId}] ${label}` } })
  await prisma.spaceMember.create({ data: { spaceId: id, userId: user.id, role: 'OWNER' } })
  if (trialEndsAt) await prisma.spaceDeckAccess.create({ data: { spaceId: id, deckAppId: DECK, trialEndsAt } })
  return { user, spaceId: id, name: `[e2e-wd-${runId}] ${label}` }
}

const userRow = (id: string) => prisma.user.findUnique({ where: { id } })
const hashRows = (email: string) =>
  prisma.withdrawnCustomer.findMany({ where: { emailHash: customerEmailHash(email) } })

beforeAll(async () => {
  expect(process.env.DATABASE_URL ?? '').toContain('tumkfkfgzkmisguyaghn')
  process.env.CUSTOMER_HMAC_KEY = 'ab'.repeat(32)
  savedProduct = await prisma.billingDeckProduct.findUnique({ where: { id: DECK } })
  await prisma.billingDeckProduct.upsert({
    where: { id: DECK },
    create: { id: DECK, name: '모집 관리', pricingMode: 'SUBSCRIPTION', monthlyPrice: 10000, isActive: true },
    update: { pricingMode: 'SUBSCRIPTION', isActive: true, paidActivatedAt: null },
  })
})

beforeEach(() => {
  updateUserById.mockReset().mockResolvedValue({ error: null })
  deleteUser.mockReset().mockResolvedValue({ error: null })
})

afterAll(async () => {
  try {
    for (const e of emails) await prisma.withdrawnCustomer.deleteMany({ where: { emailHash: customerEmailHash(e) } })
    await prisma.agentToken.deleteMany({ where: { agent: { spaceId: { in: spaceIds } } } })
    await prisma.workerToken.deleteMany({ where: { spaceId: { in: spaceIds } } })
    await prisma.spaceAgent.deleteMany({ where: { spaceId: { in: spaceIds } } })
    await prisma.trialNoticeLog.deleteMany({ where: { spaceId: { in: spaceIds } } })
    await prisma.deckDataPurge.deleteMany({ where: { spaceId: { in: spaceIds } } })
    await prisma.accountDeletionJob.deleteMany({ where: { userId: { in: userIds } } })
    await prisma.adminAuditLog.deleteMany({ where: { targetType: 'user', targetId: { in: userIds } } })
    await prisma.space.deleteMany({ where: { id: { in: spaceIds } } })
    await prisma.user.deleteMany({ where: { id: { in: userIds } } })
    if (savedProduct) {
      const { id, createdAt, updatedAt, ...rest } = savedProduct
      void createdAt
      void updatedAt
      await prisma.billingDeckProduct.update({ where: { id }, data: rest })
    } else {
      await prisma.billingDeckProduct.delete({ where: { id: DECK } }).catch(() => undefined)
    }
  } finally {
    if (savedKey === undefined) delete process.env.CUSTOMER_HMAC_KEY
    else process.env.CUSTOMER_HMAC_KEY = savedKey
    await prisma.$disconnect()
  }
})

describe('신청', () => {
  it('체험 중인 solo 소유자는 WITHDRAWN 이 되고 ban·해시 행·토큰 폐기가 함께 처리된다', async () => {
    const s = await makeSolo('request')
    const agent = await prisma.spaceAgent.create({
      data: { spaceId: s.spaceId, name: 'a', kind: 'agent', scopes: [] },
    })
    await prisma.workerToken.create({
      data: { spaceId: s.spaceId, name: 'w', tokenHash: randomUUID(), expiresAt: new Date(Date.now() + DAY) },
    })
    await prisma.agentToken.create({ data: { agentId: agent.id, tokenHash: randomUUID() } })

    const r = await requestWithdrawal(s.user.id, 'PRICE')

    expect(r.authSynced).toBe(true)
    expect(r.deleteSpaces.map((x) => x.id)).toEqual([s.spaceId])
    expect(updateUserById).toHaveBeenCalledWith(
      s.user.id,
      expect.objectContaining({ ban_duration: '87600h', app_metadata: { withdrawn: true } })
    )
    expect(await userRow(s.user.id)).toMatchObject({
      withdrawalStatus: 'WITHDRAWN',
      withdrawalReason: 'PRICE',
      authBanSynced: true,
    })
    const rows = await hashRows(s.user.email)
    expect(rows).toHaveLength(1)
    expect(rows[0].trialDeckIds).toEqual([DECK])
    expect(rows[0].deleteAfter.getTime()).toBeGreaterThan(Date.now() + 1000 * DAY)
    expect(await prisma.workerToken.count({ where: { spaceId: s.spaceId, revokedAt: null } })).toBe(0)
    expect(await prisma.agentToken.count({ where: { agentId: agent.id, revokedAt: null } })).toBe(0)
  })

  it('같은 계정으로 다시 신청하면 ALREADY 로 거절하고 해시 행을 늘리지 않는다', async () => {
    const s = await makeSolo('already')
    await requestWithdrawal(s.user.id, null)
    await expect(requestWithdrawal(s.user.id, null)).rejects.toMatchObject({ code: 'ALREADY' })
    expect(await hashRows(s.user.email)).toHaveLength(1)
  })

  it('유료 구독 중인 solo 공간이 있으면 BLOCKED(BILLING) 이고 아무것도 바꾸지 않는다', async () => {
    const s = await makeSolo('paid')
    const sub = await prisma.spaceSubscription.create({
      data: { spaceId: s.spaceId, status: 'ACTIVE', currentPeriodEnd: new Date(Date.now() + 10 * DAY) },
    })
    await prisma.subscriptionItem.create({
      data: { subscriptionId: sub.id, type: 'DECK', deckAppId: DECK, priceSnapshot: 10000 },
    })
    const err = await requestWithdrawal(s.user.id, null).catch((e) => e)
    expect(err).toBeInstanceOf(WithdrawalError)
    expect(err).toMatchObject({ code: 'BLOCKED', block: { reason: 'BILLING' } })
    expect((await userRow(s.user.id))?.withdrawalStatus).toBeNull()
    expect(await hashRows(s.user.email)).toHaveLength(0)
    expect(updateUserById).not.toHaveBeenCalled()
  })

  it('ban 호출이 실패하면 authBanSynced=false 로 남고 retryPendingAuthBans 가 동기화한다', async () => {
    const s = await makeSolo('ban-fail')
    updateUserById.mockResolvedValueOnce({ error: { message: 'down' } })
    const r = await requestWithdrawal(s.user.id, null)
    expect(r.authSynced).toBe(false)
    expect(await userRow(s.user.id)).toMatchObject({ withdrawalStatus: 'WITHDRAWN', authBanSynced: false })

    await retryPendingAuthBans()

    expect((await userRow(s.user.id))?.authBanSynced).toBe(true)
    expect(updateUserById).toHaveBeenCalledTimes(2)
  })
})

describe('복구', () => {
  it('복구하면 상태·해시 행이 지워지고 ban 이 해제된다', async () => {
    const s = await makeSolo('restore')
    await requestWithdrawal(s.user.id, 'OTHER')
    updateUserById.mockClear()

    await restoreWithdrawal(s.user.id, OPERATOR)

    expect(updateUserById).toHaveBeenCalledWith(
      s.user.id,
      expect.objectContaining({ ban_duration: 'none' })
    )
    expect(await userRow(s.user.id)).toMatchObject({
      withdrawalStatus: null,
      withdrawnAt: null,
      withdrawalReason: null,
    })
    expect(await hashRows(s.user.email)).toHaveLength(0)
  })

  it('ban 해제에 실패하면 AUTH 오류이고 상태를 바꾸지 않는다', async () => {
    const s = await makeSolo('restore-fail')
    await requestWithdrawal(s.user.id, null)
    updateUserById.mockResolvedValueOnce({ error: { message: 'down' } })
    await expect(restoreWithdrawal(s.user.id, OPERATOR)).rejects.toMatchObject({ code: 'AUTH' })
    expect((await userRow(s.user.id))?.withdrawalStatus).toBe('WITHDRAWN')
  })

  it('탈퇴 상태가 아닌 계정은 NOT_WITHDRAWN', async () => {
    const u = await makeUser('not-withdrawn')
    await expect(restoreWithdrawal(u.id, OPERATOR)).rejects.toMatchObject({ code: 'NOT_WITHDRAWN' })
  })
})

describe('삭제 승인과 체험 중복 방지', () => {
  it('30일 전에는 NOT_DUE, 지난 뒤에는 삭제되고, 같은 이메일 재가입자는 이전 체험을 이어 센다', async () => {
    const s = await makeSolo('purge')
    await requestWithdrawal(s.user.id, null)

    await expect(approveWithdrawalPurge(s.user.id, OPERATOR)).rejects.toMatchObject({ code: 'NOT_DUE' })
    expect((await userRow(s.user.id))?.withdrawalStatus).toBe('WITHDRAWN')

    await prisma.user.update({
      where: { id: s.user.id },
      data: { withdrawnAt: new Date(Date.now() - 31 * DAY) },
    })
    const result = await approveWithdrawalPurge(s.user.id, OPERATOR)

    expect(result).toEqual({ status: 'DONE', soloSpaceIds: [s.spaceId] })
    expect(deleteUser).toHaveBeenCalledWith(s.user.id)
    expect(await userRow(s.user.id)).toBeNull()
    expect(await prisma.space.findUnique({ where: { id: s.spaceId } })).toBeNull()
    // 해시 행은 3년 보관이라 남는다.
    expect(await hashRows(s.user.email)).toHaveLength(1)

    // 같은 이메일로 재가입 + 새 공간
    const again = await makeUser('again', s.user.email)
    const newSpaceId = cuidLike()
    spaceIds.push(newSpaceId)
    await prisma.space.create({ data: { id: newSpaceId, name: `[e2e-wd-${runId}] new` } })
    await prisma.spaceMember.create({ data: { spaceId: newSpaceId, userId: again.id, role: 'OWNER' } })

    expect(await findTrialUsedElsewhere(newSpaceId, [DECK, 'finance'])).toEqual([DECK])
  })

  it('해시 키가 없으면 보관 해시를 조회하지 않는다', async () => {
    const other = await makeSolo('nohash', null)
    const key = process.env.CUSTOMER_HMAC_KEY
    await prisma.withdrawnCustomer.create({
      data: {
        emailHash: customerEmailHash(other.user.email),
        trialDeckIds: [DECK],
        withdrawnAt: new Date(),
        deleteAfter: new Date(Date.now() + DAY),
      },
    })
    delete process.env.CUSTOMER_HMAC_KEY
    try {
      expect(await findTrialUsedElsewhere(other.spaceId, [DECK])).toEqual([])
    } finally {
      process.env.CUSTOMER_HMAC_KEY = key
    }
  })
})

describe('미구독 데이터 파기 보류', () => {
  async function ownersNoticed(spaceId: string, trialEndsAt: Date, owners: string[]) {
    await prisma.trialNoticeLog.createMany({
      data: owners.map((userId) => ({
        spaceId,
        deckAppId: DECK,
        kind: 'PURGE_SOON' as const,
        trialEndsAt,
        userId,
        sentAt: new Date(Date.now() - 8 * DAY),
      })),
    })
  }
  const outcome = async (name: string) => {
    const r = await runDeckDataPurge({ dryRun: true })
    return r.list?.find((o) => o.spaceName === name)?.result
  }

  it('소유자가 탈퇴를 신청하면 eligible 이던 공간이 owner_withdrawing 으로 멈춘다', async () => {
    const trialEndsAt = new Date(Date.now() - 40 * DAY)
    const s = await makeSolo('purge-hold', trialEndsAt)
    await ownersNoticed(s.spaceId, trialEndsAt, [s.user.id])
    expect(await outcome(s.name)).toBe('eligible')

    await requestWithdrawal(s.user.id, null)

    expect(await outcome(s.name)).toBe('owner_withdrawing')
  })

  it('공동 소유 공간은 남는 소유자가 있으면 한 명이 탈퇴해도 계속 판정한다', async () => {
    const trialEndsAt = new Date(Date.now() - 40 * DAY)
    const a = await makeSolo('co-a', trialEndsAt)
    const b = await makeUser('co-b')
    await prisma.spaceMember.create({ data: { spaceId: a.spaceId, userId: b.id, role: 'OWNER' } })
    await ownersNoticed(a.spaceId, trialEndsAt, [a.user.id, b.id])

    await requestWithdrawal(a.user.id, null)

    expect(await outcome(a.name)).toBe('eligible')
    expect(await prisma.spaceDeckAccess.count({ where: { spaceId: a.spaceId } })).toBe(1)
  })
})

describe('2차 보완 케이스', () => {
  it('체험 중 구독 예약(awaitingTrialEnd)만 있어도 checkWithdrawable 은 PAID, 신청은 BLOCKED(BILLING)', async () => {
    const s = await makeSolo('reserved')
    const sub = await prisma.spaceSubscription.create({
      data: { spaceId: s.spaceId, status: 'ACTIVE', currentPeriodEnd: new Date(Date.now() + 10 * DAY) },
    })
    await prisma.subscriptionItem.create({
      data: {
        subscriptionId: sub.id,
        type: 'DECK',
        deckAppId: DECK,
        priceSnapshot: 10000,
        awaitingTrialEnd: true,
      },
    })
    expect(await checkWithdrawable(s.user.id)).toMatchObject({ ok: false, reason: 'PAID' })
    await expect(requestWithdrawal(s.user.id, null)).rejects.toMatchObject({
      code: 'BLOCKED',
      block: { reason: 'BILLING' },
    })
    expect((await userRow(s.user.id))?.withdrawalStatus).toBeNull()
  })

  it('공동 소유자 A 가 탈퇴한 뒤 B 가 신청하면 SOLE_OWNER 로 막힌다', async () => {
    const a = await makeSolo('co-owner-a', null)
    const b = await makeUser('co-owner-b')
    const c = await makeUser('co-owner-c')
    await prisma.spaceMember.create({ data: { spaceId: a.spaceId, userId: b.id, role: 'OWNER' } })
    await prisma.spaceMember.create({ data: { spaceId: a.spaceId, userId: c.id, role: 'MEMBER' } })

    await requestWithdrawal(a.user.id, null)
    await expect(requestWithdrawal(b.id, null)).rejects.toMatchObject({
      code: 'BLOCKED',
      block: { reason: 'SOLE_OWNER' },
    })
    expect((await userRow(b.id))?.withdrawalStatus).toBeNull()
  })

  it('신청하면 solo 공간의 대기 중 초대가 철회된다', async () => {
    const s = await makeSolo('invite', null)
    const inv = await prisma.spaceInvitation.create({
      data: {
        spaceId: s.spaceId,
        email: `invitee-${runId}@example.test`,
        role: 'MEMBER',
        tokenHash: randomUUID(),
        invitedById: s.user.id,
        expiresAt: new Date(Date.now() + 7 * DAY),
      },
    })
    await requestWithdrawal(s.user.id, null)
    expect((await prisma.spaceInvitation.findUnique({ where: { id: inv.id } }))?.revokedAt).not.toBeNull()
  })

  it('삭제 승인 중 재검사에 막히면(BLOCKED) 사용자는 WITHDRAWN 으로 되돌아간다', async () => {
    const s = await makeSolo('revert', null)
    await requestWithdrawal(s.user.id, null)
    await prisma.user.update({
      where: { id: s.user.id },
      data: { withdrawnAt: new Date(Date.now() - 31 * DAY) },
    })
    // 유예 중 다른 구성원이 합류 → solo 가 아니게 되어 유일 OWNER 로 막힌다
    const m = await makeUser('revert-member')
    await prisma.spaceMember.create({ data: { spaceId: s.spaceId, userId: m.id, role: 'MEMBER' } })

    const r = await approveWithdrawalPurge(s.user.id, OPERATOR)

    expect(r.status).toBe('BLOCKED')
    expect((await userRow(s.user.id))?.withdrawalStatus).toBe('WITHDRAWN')
    expect(deleteUser).not.toHaveBeenCalled()
  })

  it('cron(processDeletionJobs)에서 막힌 탈퇴 삭제 작업도 PURGING 사용자를 WITHDRAWN 으로 되돌린다', async () => {
    const s = await makeSolo('cron-revert', null)
    const m = await makeUser('cron-member')
    await prisma.spaceMember.create({ data: { spaceId: s.spaceId, userId: m.id, role: 'MEMBER' } })
    await prisma.user.update({
      where: { id: s.user.id },
      data: {
        withdrawalStatus: 'PURGING',
        withdrawnAt: new Date(Date.now() - 31 * DAY),
        authBanSynced: true,
      },
    })
    const job = await createDeletionJob(s.user.id, OPERATOR, 'WITHDRAWAL')
    // cron 이 집도록(생성 5분 경과, 가장 오래된 작업) 시각을 과거로 돌린다.
    await prisma.accountDeletionJob.update({
      where: { id: job.id },
      data: { createdAt: new Date('2000-01-01'), updatedAt: new Date('2000-01-01') },
    })

    await processDeletionJobs(1)

    expect((await prisma.accountDeletionJob.findUnique({ where: { id: job.id } }))?.blockDetail).not.toBeNull()
    expect((await userRow(s.user.id))?.withdrawalStatus).toBe('WITHDRAWN')
  })

  it('CUSTOMER_HMAC_KEY 가 없으면 복구는 ban 해제 전에 실패한다', async () => {
    const s = await makeSolo('restore-nokey')
    await requestWithdrawal(s.user.id, null)
    updateUserById.mockClear()
    const key = process.env.CUSTOMER_HMAC_KEY
    delete process.env.CUSTOMER_HMAC_KEY
    try {
      await expect(restoreWithdrawal(s.user.id, OPERATOR)).rejects.toThrow()
    } finally {
      process.env.CUSTOMER_HMAC_KEY = key
    }
    expect(updateUserById).not.toHaveBeenCalled()
    expect((await userRow(s.user.id))?.withdrawalStatus).toBe('WITHDRAWN')
  })
})
