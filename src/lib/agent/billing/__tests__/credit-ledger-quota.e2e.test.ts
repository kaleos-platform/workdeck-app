/** @jest-environment node */
// 원장이 처음 만든 월 칸의 이미지·텍스트 포함량이 기존 ensureCreditRow 와 같다(env 덮어쓰기 유지).
import './quota-env'
import { prisma } from '@/lib/prisma'
import { ensureCreditRow } from '@/lib/ai/credit'
import { jobFixture, createJob } from '@/lib/agent/jobs/__tests__/job-fixture'
import { commitResponse } from '../credit-ledger'

const d = process.env.DATABASE_URL ? describe : describe.skip
const fx = jobFixture('q1')

d('원장이 만든 월 칸의 포함량 (실 DB)', () => {
  beforeAll(fx.seed)
  afterAll(async () => {
    await prisma.agentCreditEntry.deleteMany({ where: { spaceId: fx.SPACE_ID } })
    await fx.cleanup()
    await prisma.workspaceAiCredit.deleteMany({ where: { spaceId: fx.SPACE_ID } })
    await fx.teardown()
    await prisma.$disconnect()
  })

  it('원장이 먼저 만든 칸 = ensureCreditRow 가 만든 칸(env 포함량)', async () => {
    const j = await createJob(fx.turnInput('1.0')) // 예약 → 원장이 칸 생성
    const ym = (await prisma.agentJob.findUniqueOrThrow({ where: { id: j.jobId } }))
      .creditYearMonth as string
    const byLedger = await prisma.workspaceAiCredit.findUniqueOrThrow({
      where: { spaceId_yearMonth: { spaceId: fx.SPACE_ID, yearMonth: ym } },
    })
    expect(byLedger).toMatchObject({ imageQuota: 7, textQuota: 9 })
    await prisma.workspaceAiCredit.delete({ where: { id: byLedger.id } })
    await ensureCreditRow(fx.SPACE_ID, ym)
    const byOld = await prisma.workspaceAiCredit.findUniqueOrThrow({
      where: { spaceId_yearMonth: { spaceId: fx.SPACE_ID, yearMonth: ym } },
    })
    expect([byOld.imageQuota, byOld.textQuota, byOld.textTokenQuota]).toEqual([
      byLedger.imageQuota,
      byLedger.textQuota,
      byLedger.textTokenQuota,
    ])
  })
})
