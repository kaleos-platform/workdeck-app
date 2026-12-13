/** AgentJob 생성·전이·취소 e2e — 실 DB. */
import { prisma } from '@/lib/prisma'
import { cancelJob, createJobWithTurn, setJobStatus } from '../job'
import { finishTurn, startTurn } from '@/lib/agent/turns/queue'
import { jobFixture, createJob } from './job-fixture'

const d = process.env.DATABASE_URL ? describe : describe.skip
const fx = jobFixture('j1')

d('AgentJob (실 DB)', () => {
  beforeAll(fx.seed)
  afterAll(async () => {
    await fx.teardown()
    await prisma.$disconnect()
  })
  afterEach(fx.cleanup)

  const setStatus = (jobId: string, s: Parameters<typeof setJobStatus>[2]) =>
    prisma.$transaction((tx) => setJobStatus(tx, jobId, s))

  it('같은 메시지를 두 번 만들면 Job 하나·턴 하나', async () => {
    const i = fx.turnInput()
    const a = await createJob(i)
    const b = await createJob(i)
    expect(a.created).toBe(true)
    expect(b).toMatchObject({ created: false, id: a.id, jobId: a.jobId })
    expect(await prisma.agentJob.count({ where: { spaceId: fx.SPACE_ID } })).toBe(1)
    expect(await prisma.agentTurn.count({ where: { spaceId: fx.SPACE_ID } })).toBe(1)
    expect(await prisma.agentTurn.findUnique({ where: { id: a.id } })).toMatchObject({
      jobId: a.jobId,
      status: 'QUEUED',
    })
    expect(await prisma.agentJob.findUnique({ where: { id: a.jobId } })).toMatchObject({
      status: 'QUEUED',
      assignedAgentId: fx.AGENT_ID,
      requesterUserId: fx.USER_ID,
      origin: 'slack',
      stateVersion: 1,
    })
  })

  it('같은 메시지를 동시에 만들어도 Job 하나·턴 하나', async () => {
    const i = fx.turnInput()
    const rs = await Promise.all([createJob(i), createJob(i), createJob(i)])
    expect(new Set(rs.map((r) => r.id)).size).toBe(1)
    expect(new Set(rs.map((r) => r.jobId)).size).toBe(1)
    expect(await prisma.agentJob.count({ where: { spaceId: fx.SPACE_ID } })).toBe(1)
    expect(await prisma.agentTurn.count({ where: { spaceId: fx.SPACE_ID } })).toBe(1)
  })

  it('이미 Job 없는 턴이 있는 메시지면 그 턴을 돌려주고 Job 을 만들지 않는다', async () => {
    const i = fx.turnInput()
    const turn = await prisma.agentTurn.create({
      data: {
        spaceId: i.spaceId,
        agentId: i.agentId,
        executor: i.executor,
        channelId: i.channelId,
        threadTs: i.threadTs,
        messageTs: i.messageTs,
        requesterUserId: i.requesterUserId,
        requesterSlackUserId: i.requesterSlackUserId,
        workId: 'wk_e2e_j1_legacy',
        input: {},
        untrustedContext: false,
        deadlineAt: new Date(Date.now() + 60_000),
      },
    })
    const r = await createJobWithTurn(i)
    expect(r).toMatchObject({ id: turn.id, created: false, jobId: null })
    expect(await prisma.agentJob.count({ where: { spaceId: fx.SPACE_ID } })).toBe(0)
  })

  it('턴 INSERT 가 실패하면 Job 도 남지 않는다', async () => {
    const i = { ...fx.turnInput(), input: undefined as never }
    await expect(createJobWithTurn(i)).rejects.toThrow()
    expect(await prisma.agentJob.count({ where: { spaceId: fx.SPACE_ID } })).toBe(0)
  })

  it('setJobStatus: 전이마다 stateVersion+1, cardDirtyAt 채움, 종료면 finishedAt', async () => {
    const { jobId } = await createJob(fx.turnInput())
    await setStatus(jobId, 'RUNNING')
    const running = await prisma.agentJob.findUniqueOrThrow({ where: { id: jobId } })
    expect(running).toMatchObject({ status: 'RUNNING', stateVersion: 2, finishedAt: null })
    expect(running.cardDirtyAt).toBeInstanceOf(Date)
    await setStatus(jobId, 'RUNNING') // 같은 상태는 무시
    expect((await prisma.agentJob.findUniqueOrThrow({ where: { id: jobId } })).stateVersion).toBe(2)
    await setStatus(jobId, 'DONE')
    const done = await prisma.agentJob.findUniqueOrThrow({ where: { id: jobId } })
    expect(done).toMatchObject({ status: 'DONE', stateVersion: 3 })
    expect(done.finishedAt).toBeInstanceOf(Date)
    // 종료 뒤 전이는 무시한다.
    await setStatus(jobId, 'FAILED')
    await setStatus(jobId, 'CANCELED')
    expect(await prisma.agentJob.findUniqueOrThrow({ where: { id: jobId } })).toMatchObject({
      status: 'DONE',
      stateVersion: 3,
    })
  })

  it('cancelJob: Job CANCELED·턴 FAILED(canceled)·자격 폐기·답장 대기', async () => {
    const { id, jobId } = await createJob(fx.turnInput())
    const started = await startTurn(id)
    expect(started).not.toBeNull()
    expect(await cancelJob(jobId, fx.USER_ID)).toBe(true)
    expect(await prisma.agentJob.findUniqueOrThrow({ where: { id: jobId } })).toMatchObject({
      status: 'CANCELED',
      canceledById: fx.USER_ID,
    })
    expect(await prisma.agentTurn.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: 'FAILED',
      error: 'canceled',
      replyStatus: 'PENDING',
      replyText: '요청자가 취소했습니다',
    })
    const cred = await prisma.agentTurnCredential.findUnique({ where: { turnId: id } })
    expect(cred?.revokedAt).toBeInstanceOf(Date)
    // 취소된 Job 의 finishTurn 은 Job 상태를 되돌리지 않는다(턴은 이미 FAILED 라 false).
    expect(await finishTurn(id, { ok: true, text: 'x' }, 'x')).toBe(false)
    expect((await prisma.agentJob.findUniqueOrThrow({ where: { id: jobId } })).status).toBe(
      'CANCELED'
    )
    // 이미 종료된 Job 취소는 false.
    expect(await cancelJob(jobId, fx.USER_ID)).toBe(false)
  })

  it('cancelJob: QUEUED 턴도 닫고, 취소된 Job 의 QUEUED 턴 claim 은 null', async () => {
    const { id, jobId } = await createJob(fx.turnInput())
    expect(await cancelJob(jobId, fx.USER_ID)).toBe(true)
    expect((await prisma.agentTurn.findUniqueOrThrow({ where: { id } })).status).toBe('FAILED')
    expect(await startTurn(id)).toBeNull()
  })

  it('claim 은 Job 을 RUNNING, finish 는 DONE/FAILED 로 바꾼다', async () => {
    const a = await createJob(fx.turnInput('2.0'))
    expect(await startTurn(a.id)).not.toBeNull()
    expect((await prisma.agentJob.findUniqueOrThrow({ where: { id: a.jobId } })).status).toBe(
      'RUNNING'
    )
    expect(await finishTurn(a.id, { ok: true, text: 'ok' }, 'ok')).toBe(true)
    expect((await prisma.agentJob.findUniqueOrThrow({ where: { id: a.jobId } })).status).toBe(
      'DONE'
    )
    const b = await createJob(fx.turnInput('3.0'))
    await startTurn(b.id)
    await finishTurn(b.id, { ok: false, error: 'boom' }, 'x')
    expect((await prisma.agentJob.findUniqueOrThrow({ where: { id: b.jobId } })).status).toBe(
      'FAILED'
    )
  })
})
