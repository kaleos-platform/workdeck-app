/** Job 복구(I5)와 30일 정리 — 실 DB. */
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { recoverJobs, recoverOne } from '../tick'
import { GET as sweep } from '../../../../../app/api/cron/agent-conversations-sweep/route'
import { jobFixture, createJob } from './job-fixture'

const d = process.env.DATABASE_URL ? describe : describe.skip
const fx = jobFixture('rc')
const dl = () => ({ endsAt: Date.now() + 120_000 })
const getJob = (id: string) => prisma.agentJob.findUniqueOrThrow({ where: { id } })
let seq = 0

d('recoverJobs · Job 정리 (실 DB)', () => {
  beforeAll(fx.seed)
  afterAll(async () => {
    await fx.teardown()
    await prisma.$disconnect()
  })
  afterEach(fx.cleanup)

  const orphanJob = (status = 'QUEUED') =>
    prisma.agentJob.create({
      data: {
        spaceId: fx.SPACE_ID,
        requesterUserId: fx.USER_ID,
        channelId: 'C1',
        threadTs: '9.0',
        messageTs: `9.${++seq}`,
        assignedAgentId: fx.AGENT_ID,
        status,
      },
    })

  it('턴이 없는 비종료 Job → FAILED(stateVersion+1, finishedAt, 카드 더러움)', async () => {
    const j = await orphanJob()
    expect(await recoverOne(j.id)).toBe('FAILED')
    expect(await getJob(j.id)).toMatchObject({ status: 'FAILED', stateVersion: 2 })
    expect((await getJob(j.id)).finishedAt).toBeInstanceOf(Date)
  })

  it.each([
    ['DONE', 'DONE'],
    ['FAILED', 'FAILED'],
  ] as const)('모든 턴이 %s 로 끝난 비종료 Job → %s', async (turnStatus, expected) => {
    const { id, jobId } = await createJob(fx.turnInput(`rc-${turnStatus}.0`))
    await prisma.agentTurn.update({
      where: { id },
      data: { status: turnStatus, finishedAt: new Date() },
    })
    expect(await recoverOne(jobId)).toBe(expected)
    expect((await getJob(jobId)).status).toBe(expected)
  })

  it('진행 중인 턴이 있으면 건드리지 않고, 후보 목록에도 오르지 않는다', async () => {
    const { jobId } = await createJob(fx.turnInput('rc-active.0'))
    expect(await recoverOne(jobId)).toBe('skip')
    await recoverJobs(dl(), 5)
    expect(await getJob(jobId)).toMatchObject({ status: 'QUEUED', stateVersion: 1 })
  })

  it('종료된 Job 은 그대로(멱등)', async () => {
    const j = await orphanJob('DONE')
    expect(await recoverOne(j.id)).toBe('skip')
    expect((await getJob(j.id)).stateVersion).toBe(1)
  })

  it('recoverJobs 는 createdAt 오래된 순으로 처리하고 개수를 돌려준다', async () => {
    const a = await orphanJob()
    const b = await orphanJob()
    await prisma.agentJob.update({
      where: { id: a.id },
      data: { createdAt: new Date(Date.now() - 3_600_000) },
    })
    const r = await recoverJobs(dl(), 5)
    expect(r.processed).toBeGreaterThanOrEqual(2)
    expect((await getJob(a.id)).status).toBe('FAILED')
    expect((await getJob(b.id)).status).toBe('FAILED')
  })

  it('sweep: 종료 30일 + 남은 턴 없음 + 남은 예약 없음인 Job 만 지운다', async () => {
    const old = new Date(Date.now() - 31 * 24 * 3_600_000)
    const mk = (extra: object = {}) =>
      prisma.agentJob.create({
        data: {
          spaceId: fx.SPACE_ID,
          requesterUserId: fx.USER_ID,
          channelId: 'C1',
          threadTs: '8.0',
          messageTs: `8.${++seq}`,
          assignedAgentId: fx.AGENT_ID,
          status: 'DONE',
          finishedAt: old,
          ...extra,
        },
      })
    const deletable = await mk()
    const recent = await mk({ finishedAt: new Date() })
    const reserved = await mk({ creditReservedMicroUsd: 5 })
    const running = await mk({ status: 'RUNNING', finishedAt: null })
    const withTurn = await mk()
    await prisma.agentTurn.create({
      data: {
        spaceId: fx.SPACE_ID,
        agentId: fx.AGENT_ID,
        executor: 'workdeck',
        status: 'DONE',
        finishedAt: old,
        replyStatus: 'NEEDS_REVIEW', // 사람 확인 대기라 턴이 남는다
        channelId: 'C1',
        threadTs: '8.0',
        messageTs: `8.t${seq}`,
        requesterUserId: fx.USER_ID,
        requesterSlackUserId: 'U1',
        workId: `wk_rc_${seq}`,
        input: {},
        untrustedContext: false,
        deadlineAt: old,
        jobId: withTurn.id,
      },
    })
    const prev = process.env.CRON_SECRET
    process.env.CRON_SECRET = 'cron-test'
    try {
      const res = await sweep(
        new NextRequest('http://localhost/api/cron/agent-conversations-sweep', {
          headers: { authorization: 'Bearer cron-test' },
        })
      )
      expect(res.status).toBe(200)
    } finally {
      if (prev === undefined) delete process.env.CRON_SECRET
      else process.env.CRON_SECRET = prev
    }
    const left = async (id: string) =>
      (await prisma.agentJob.findUnique({ where: { id } })) !== null
    expect(await left(deletable.id)).toBe(false)
    expect(await left(recent.id)).toBe(true)
    expect(await left(reserved.id)).toBe(true)
    expect(await left(running.id)).toBe(true)
    expect(await left(withTurn.id)).toBe(true)
  })
})
