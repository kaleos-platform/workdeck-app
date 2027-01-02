/** @jest-environment node */
/**
 * 실 DB 계정 삭제 e2e — 잠금 SQL·FK(SetNull/Restrict)·작업 원장 단계를 실제로 확인한다.
 * Supabase Auth 에는 없는 사용자라 Auth 삭제는 404(성공 간주), 스토리지 sweep 은 빈 접두사 조회.
 * DB URL·Supabase service role 이 없으면 skip.
 */
import { randomUUID } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { createDeletionJob, executeUserDeletion } from '../delete-user'

const RUN =
  !!(process.env.DIRECT_URL || process.env.DATABASE_URL) &&
  !!process.env.SUPABASE_SERVICE_ROLE_KEY &&
  !!process.env.NEXT_PUBLIC_SUPABASE_URL
const d = RUN ? describe : describe.skip

d('계정 삭제 e2e (실 DB)', () => {
  const userId = randomUUID()
  const spaceId = `e2e-del-${randomUUID()}`
  let chargeId = ''
  let jobId = ''

  beforeAll(async () => {
    await prisma.user.create({ data: { id: userId, email: `e2e-del-${userId}@example.test` } })
    await prisma.space.create({ data: { id: spaceId, name: 'e2e 삭제 공간' } })
    await prisma.spaceMember.create({ data: { spaceId, userId, role: 'OWNER' } })
    const charge = await prisma.billingCharge.create({
      data: {
        spaceId,
        orderId: `e2e_del_${userId}`,
        amount: 1100,
        supplyAmount: 1000,
        vatAmount: 100,
        status: 'PAID',
        provider: 'toss',
        periodStart: new Date(),
        periodEnd: new Date(),
        breakdown: [],
      },
    })
    chargeId = charge.id
  })

  afterAll(async () => {
    await prisma.billingCharge.deleteMany({ where: { id: chargeId } })
    await prisma.accountDeletionJob.deleteMany({ where: { userId } })
    await prisma.companyFileDeletion.deleteMany({ where: { spaceId } })
    await prisma.adminAuditLog.deleteMany({ where: { targetType: 'user', targetId: userId } })
    await prisma.space.deleteMany({ where: { id: spaceId } })
    await prisma.user.deleteMany({ where: { id: userId } })
    await prisma.$disconnect()
  })

  it('solo Space·User 삭제, 결제 기록은 스냅샷과 함께 남고 작업은 DONE', async () => {
    jobId = (await createDeletionJob(userId, 'e2e-operator', 'ADMIN_DELETE')).id
    const r = await executeUserDeletion(jobId)
    expect(r).toEqual({ status: 'DONE', soloSpaceIds: [spaceId] })

    expect(await prisma.user.findUnique({ where: { id: userId } })).toBeNull()
    expect(await prisma.space.findUnique({ where: { id: spaceId } })).toBeNull()
    expect(await prisma.billingCharge.findUnique({ where: { id: chargeId } })).toMatchObject({
      spaceId: null,
      status: 'PAID',
      spaceNameSnapshot: 'e2e 삭제 공간',
      ownerEmailAtDetach: `e2e-del-${userId}@example.test`,
    })
    const job = await prisma.accountDeletionJob.findUnique({ where: { id: jobId } })
    expect(job).toMatchObject({ stage: 'DONE', soloSpaceIds: [spaceId], leaseUntil: null })

    expect(
      await prisma.adminAuditLog.count({ where: { action: 'user.delete', targetId: userId } })
    ).toBe(1)

    // 다시 실행해도 그대로 DONE
    expect(await executeUserDeletion(jobId)).toEqual({ status: 'DONE', soloSpaceIds: [spaceId] })
  })
})
