/** AgentJob 생성·전이·취소 e2e — 실 DB. */
import { prisma } from '@/lib/prisma'
import { cancelJob, createJobWithTurn, setJobStatus } from '../job'
import { finishTurn, startTurn } from '@/lib/agent/turns/queue'
import { turnPrincipalOf } from '@/lib/agent/identity/turn-credential'
import { buildToolContext, runTool } from '@/lib/agent/tools/run-tool'
import type { ToolDefinition } from '@/lib/agent/tools/types'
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

  it('턴 없이 남은 고아 Job 이 있으면 그 Job 아래에 턴을 만들어 복구한다', async () => {
    const i = fx.turnInput('orphan.0')
    const orphan = await prisma.agentJob.create({
      data: {
        spaceId: i.spaceId,
        requesterUserId: i.requesterUserId,
        channelId: i.channelId,
        threadTs: i.threadTs,
        messageTs: i.messageTs,
        assignedAgentId: i.agentId,
      },
    })
    const r = await createJob(i)
    expect(r).toMatchObject({ created: true, jobId: orphan.id })
    expect(await prisma.agentJob.count({ where: { spaceId: fx.SPACE_ID } })).toBe(1)
    expect(await prisma.agentTurn.findUnique({ where: { id: r.id } })).toMatchObject({
      jobId: orphan.id,
      status: 'QUEUED',
    })
  })

  it('예약 흔적(creditYearMonth)이 없는 고아 Job 도 복구하면서 예약한다', async () => {
    const prev = process.env.AGENT_CREDIT_RESERVE_MICROUSD
    process.env.AGENT_CREDIT_RESERVE_MICROUSD = '5000'
    try {
      const i = fx.turnInput('orphan.1')
      const orphan = await prisma.agentJob.create({
        data: {
          spaceId: i.spaceId,
          requesterUserId: i.requesterUserId,
          channelId: i.channelId,
          threadTs: i.threadTs,
          messageTs: i.messageTs,
          assignedAgentId: i.agentId,
        },
      })
      const r = await createJob(i)
      expect(r).toMatchObject({ created: true, jobId: orphan.id })
      const job = await prisma.agentJob.findUniqueOrThrow({ where: { id: orphan.id } })
      expect(job.creditYearMonth).not.toBeNull()
      expect(Number(job.creditReservedMicroUsd)).toBe(5000)
      expect(
        await prisma.agentCreditEntry.count({ where: { jobId: orphan.id, kind: 'RESERVE' } })
      ).toBe(1)
    } finally {
      if (prev === undefined) delete process.env.AGENT_CREDIT_RESERVE_MICROUSD
      else process.env.AGENT_CREDIT_RESERVE_MICROUSD = prev
      await prisma.agentCreditEntry.deleteMany({ where: { spaceId: fx.SPACE_ID } })
    }
  })

  const orphanOf = (
    i: ReturnType<typeof fx.turnInput>,
    status: 'QUEUED' | 'CANCELED' | 'DONE' | 'FAILED' = 'QUEUED'
  ) =>
    prisma.agentJob.create({
      data: {
        spaceId: i.spaceId,
        requesterUserId: i.requesterUserId,
        channelId: i.channelId,
        threadTs: i.threadTs,
        messageTs: i.messageTs,
        assignedAgentId: i.agentId,
        status,
      },
    })

  it.each(['CANCELED', 'DONE', 'FAILED'] as const)(
    '이미 %s 인 고아 Job 아래에는 턴을 만들지 않는다',
    async (status) => {
      const i = fx.turnInput(`term-${status}.0`)
      const orphan = await orphanOf(i, status)
      const r = await createJobWithTurn(i)
      expect(r).toEqual({ id: null, jobId: orphan.id, created: false })
      expect(await prisma.agentTurn.count({ where: { spaceId: fx.SPACE_ID } })).toBe(0)
    }
  )

  it('고아 복구와 cancelJob 이 동시에 20회 — 종료된 Job 밑에 QUEUED 턴이 남지 않는다', async () => {
    for (let n = 0; n < 20; n++) {
      const i = fx.turnInput(`race-${n}.0`)
      const orphan = await orphanOf(i)
      const [r, canceled] = await Promise.all([
        createJobWithTurn(i),
        cancelJob(orphan.id, fx.USER_ID),
      ])
      expect(canceled).toBeTruthy()
      const job = await prisma.agentJob.findUniqueOrThrow({ where: { id: orphan.id } })
      expect(job.status).toBe('CANCELED')
      const queued = await prisma.agentTurn.count({
        where: { jobId: orphan.id, status: { in: ['QUEUED', 'RUNNING'] } },
      })
      expect(queued).toBe(0)
      if (r.id) {
        // 복구가 먼저였으면 취소가 그 턴을 FAILED 로 닫았다.
        expect((await prisma.agentTurn.findUniqueOrThrow({ where: { id: r.id } })).status).toBe(
          'FAILED'
        )
      }
    }
  })

  it('setJobStatus 가 쓴 finishedAt·cardDirtyAt 은 세션 TimeZone 과 무관하게 실제 시각(UTC)이다', async () => {
    const { jobId } = await createJob(fx.turnInput('tz.0'))
    const before = Date.now()
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL TIME ZONE 'Asia/Seoul'`
      await setJobStatus(tx, jobId, 'FAILED')
    })
    const job = await prisma.agentJob.findUniqueOrThrow({ where: { id: jobId } })
    expect(Math.abs(job.finishedAt!.getTime() - before)).toBeLessThan(5_000)
    expect(Math.abs(job.cardDirtyAt!.getTime() - before)).toBeLessThan(5_000)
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
    expect(await cancelJob(jobId, fx.USER_ID)).toBeTruthy()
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

  it('cancelJob 뒤 같은 ctx 의 runTool(directWrite)은 거부된다(I1)', async () => {
    const def: ToolDefinition = {
      name: 'e2e_job_direct_write',
      description: '',
      inputSchema: {},
      mode: 'write',
      scope: null,
      directWrite: true,
      execute: async () => ({ ok: true }),
    }
    const { id, jobId } = await createJob(fx.turnInput('rt.0'))
    const started = (await startTurn(id))!
    const turn = await prisma.agentTurn.findUniqueOrThrow({ where: { id } })
    const ctx = buildToolContext(
      turnPrincipalOf(
        turn,
        { id: fx.AGENT_ID, spaceId: fx.SPACE_ID, scopes: ['hiring:write'] },
        started.credentialId
      ),
      {}
    )
    await expect(runTool(def, ctx, {})).resolves.toEqual({ ok: true })
    expect(await cancelJob(jobId, fx.USER_ID)).toBeTruthy()
    await expect(runTool(def, ctx, {})).rejects.toThrow('작업이 끝났거나 권한이 바뀌어')
  })

  it('cancelJob: QUEUED 턴도 닫고, 취소된 Job 의 QUEUED 턴 claim 은 null', async () => {
    const { id, jobId } = await createJob(fx.turnInput())
    expect(await cancelJob(jobId, fx.USER_ID)).toEqual([id]) // 닫힌 턴 id 를 돌려준다(답글을 바로 보내도록)
    expect((await prisma.agentTurn.findUniqueOrThrow({ where: { id } })).status).toBe('FAILED')
    expect(await startTurn(id)).toBeNull()
  })

  it.each(['DONE', 'FAILED', 'CANCELED'] as const)(
    'claim 은 종료된 Job(%s)의 QUEUED 턴을 시작하지 않는다(자격·상태 변경 없음)',
    async (status) => {
      const { id, jobId } = await createJob(fx.turnInput(`term-${status}.0`))
      // cancelJob 을 거치지 않고 Job 만 직접 종료 상태로 바꾼다.
      await prisma.agentJob.update({ where: { id: jobId }, data: { status } })
      const before = await prisma.agentJob.findUniqueOrThrow({ where: { id: jobId } })
      expect(await startTurn(id)).toBeNull()
      expect((await prisma.agentTurn.findUniqueOrThrow({ where: { id } })).status).toBe('QUEUED')
      expect(await prisma.agentTurnCredential.count({ where: { turnId: id } })).toBe(0)
      const after = await prisma.agentJob.findUniqueOrThrow({ where: { id: jobId } })
      expect(after.stateVersion).toBe(before.stateVersion)
      expect(after.status).toBe(status)
    }
  )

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
