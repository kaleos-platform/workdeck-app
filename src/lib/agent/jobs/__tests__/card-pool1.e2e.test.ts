/**
 * 운영 풀(max=1)에서 카드·복구·재조정 경로가 교착하지 않는지 — 실 DB e2e.
 * 트랜잭션이 커넥션을 쥔 채 전역 prisma 쿼리를 기다리면 즉시 교착한다. prisma 첫 접근 전에 풀 크기를 1 로 고정한다.
 */
process.env.PRISMA_POOL_MAX = '1'

import { prisma } from '@/lib/prisma'
import { cancelJob } from '../job'
import { deliverJobCard } from '../card'
import { recoverJobs, recoverOne, reconcileJobCards } from '../tick'
import { touchJobCardByWorkId } from '../state'
import { jobFixture, createJob } from './job-fixture'
import { installFakeSlack } from './fake-slack'

jest.mock('@/lib/slack/token-crypto', () => ({ decryptBotToken: () => 'xoxb-test' }))

const d = process.env.DATABASE_URL ? describe : describe.skip
const fx = jobFixture('p2')
const dl = () => ({ endsAt: Date.now() + 120_000 })

d('풀 max=1 에서 카드·복구·재조정 (실 DB)', () => {
  let slack: ReturnType<typeof installFakeSlack>
  beforeAll(async () => {
    await fx.seed()
    await prisma.slackInstallation.create({
      data: {
        spaceId: fx.SPACE_ID,
        teamId: 'T-p2',
        botUserId: 'B1',
        botToken: 'enc',
        botTokenIv: 'iv',
        installedBy: fx.USER_ID,
      },
    })
  })
  afterAll(async () => {
    await fx.teardown()
    await prisma.$disconnect()
  })
  beforeEach(() => {
    slack = installFakeSlack()
  })
  afterEach(async () => {
    slack.restore()
    await fx.cleanup()
  })

  it('게시 → 취소 → 카드 갱신 → 신호·재조정', async () => {
    const { id, jobId } = await createJob(fx.turnInput('1.0'))
    expect(await deliverJobCard(jobId, dl())).toBe('posted')
    expect(await cancelJob(jobId, fx.USER_ID)).toBeTruthy()
    expect(await deliverJobCard(jobId, dl())).toBe('updated')
    expect(slack.messages[0].text).toContain('취소')
    const turn = await prisma.agentTurn.findUniqueOrThrow({
      where: { id },
      select: { workId: true },
    })
    await touchJobCardByWorkId(prisma, turn.workId)
    expect((await reconcileJobCards()).processed).toBeGreaterThanOrEqual(1)
    expect(await deliverJobCard(jobId, dl())).toBe('updated')
  })

  it('recoverOne·recoverJobs 트랜잭션', async () => {
    const { id, jobId } = await createJob(fx.turnInput('2.0'))
    await prisma.agentTurn.update({
      where: { id },
      data: { status: 'DONE', finishedAt: new Date() },
    })
    expect(await recoverOne(jobId)).toBe('DONE')
    const b = await createJob(fx.turnInput('3.0'))
    await prisma.agentTurn.update({
      where: { id: b.id },
      data: { status: 'FAILED', finishedAt: new Date() },
    })
    await recoverJobs(dl(), 5)
    expect((await prisma.agentJob.findUniqueOrThrow({ where: { id: b.jobId } })).status).toBe(
      'FAILED'
    )
  })
})
