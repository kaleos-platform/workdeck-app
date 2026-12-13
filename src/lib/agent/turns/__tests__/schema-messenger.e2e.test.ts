/**
 * 메신저 게이트웨이 스키마 계약 — 실 DB.
 * callWord 유일성, AgentTurn 중복 수신 방지, 자격 Cascade, 기본값을 확인한다.
 */
import { prisma } from '@/lib/prisma'

const RUN = Boolean(process.env.DATABASE_URL)
const d = RUN ? describe : describe.skip
const SPACE_ID = 'e2e00000-0000-4000-8000-0000000000c7'

async function makeTurn(agentId: string, messageTs: string, workId: string) {
  return prisma.agentTurn.create({
    data: {
      spaceId: SPACE_ID,
      agentId,
      executor: 'workdeck',
      channelId: 'C1',
      threadTs: messageTs,
      messageTs,
      requesterUserId: 'u-e2e',
      requesterSlackUserId: 'U1',
      workId,
      input: { text: 'hi' },
      untrustedContext: false,
      deadlineAt: new Date(Date.now() + 60_000),
    },
  })
}

d('메신저 게이트웨이 스키마', () => {
  let agentId: string

  beforeAll(async () => {
    await prisma.space.upsert({
      where: { id: SPACE_ID },
      update: {},
      create: { id: SPACE_ID, name: 'E2E Messenger', type: 'ORGANIZATION' },
    })
    const agent = await prisma.spaceAgent.create({
      data: { spaceId: SPACE_ID, name: '에밀리', kind: 'agent', scopes: [], callWord: '에밀리' },
    })
    agentId = agent.id
  })
  afterAll(async () => {
    await prisma.slackEventInbox.deleteMany({ where: { eventId: { startsWith: 'e2e-c7-' } } })
    await prisma.space.delete({ where: { id: SPACE_ID } }).catch(() => undefined)
    await prisma.$disconnect()
  })

  it('callWord: Space 안 유일, null 여러 개 허용', async () => {
    await expect(
      prisma.spaceAgent.create({
        data: { spaceId: SPACE_ID, name: '다른', kind: 'agent', scopes: [], callWord: '에밀리' },
      })
    ).rejects.toMatchObject({ code: 'P2002' })
    await prisma.spaceAgent.create({
      data: { spaceId: SPACE_ID, name: 'n1', kind: 'agent', scopes: [] },
    })
    await prisma.spaceAgent.create({
      data: { spaceId: SPACE_ID, name: 'n2', kind: 'agent', scopes: [] },
    })
  })

  it('AgentTurn (spaceId, channelId, messageTs) 유일', async () => {
    await makeTurn(agentId, '1.1', 'w-c7-1')
    await expect(makeTurn(agentId, '1.1', 'w-c7-2')).rejects.toMatchObject({ code: 'P2002' })
  })

  it('SlackEventInbox.eventId 유일', async () => {
    const data = { eventId: 'e2e-c7-ev1', teamId: 'T1', kind: 'mention', event: { a: 1 } }
    await prisma.slackEventInbox.create({ data })
    await expect(prisma.slackEventInbox.create({ data })).rejects.toMatchObject({ code: 'P2002' })
  })

  it('AgentTurnCredential.turnId 유일, 작업 삭제 시 Cascade', async () => {
    const turn = await makeTurn(agentId, '2.2', 'w-c7-3')
    const data = {
      turnId: turn.id,
      agentId,
      secretHash: 'h'.repeat(64),
      expiresAt: new Date(Date.now() + 60_000),
    }
    await prisma.agentTurnCredential.create({ data })
    await expect(prisma.agentTurnCredential.create({ data })).rejects.toMatchObject({
      code: 'P2002',
    })
    await prisma.agentTurn.delete({ where: { id: turn.id } })
    expect(await prisma.agentTurnCredential.count({ where: { turnId: turn.id } })).toBe(0)
  })

  it('기본값: executor=workdeck, restrictMembers=false, replyStatus=NONE, inbox status=RECEIVED', async () => {
    const agent = await prisma.spaceAgent.findUniqueOrThrow({ where: { id: agentId } })
    expect(agent.executor).toBe('workdeck')
    expect(agent.restrictMembers).toBe(false)
    expect(agent.allowedUserIds).toEqual([])
    const turn = await makeTurn(agentId, '3.3', 'w-c7-4')
    expect(turn.status).toBe('QUEUED')
    expect(turn.replyStatus).toBe('NONE')
    expect(turn.replyAttempts).toBe(0)
    const inbox = await prisma.slackEventInbox.create({
      data: { eventId: 'e2e-c7-ev2', teamId: 'T1', kind: 'message', event: {} },
    })
    expect(inbox.status).toBe('RECEIVED')
    expect(inbox.attempts).toBe(0)
  })

  it('AgentJob: (spaceId, channelId, messageTs) 유일, 기본값, 삭제 시 턴 jobId 는 null(SetNull)', async () => {
    const jobData = {
      spaceId: SPACE_ID,
      requesterUserId: 'u-e2e',
      channelId: 'C1',
      threadTs: '4.4',
      messageTs: '4.4',
      assignedAgentId: agentId,
    }
    const job = await prisma.agentJob.create({ data: jobData })
    expect(job).toMatchObject({
      status: 'QUEUED',
      origin: 'slack',
      stateVersion: 1,
      cardStatus: 'PENDING',
      cardRenderedVersion: 0,
      creditReservedMicroUsd: BigInt(0),
      creditUsedMicroUsd: BigInt(0),
    })
    await expect(prisma.agentJob.create({ data: jobData })).rejects.toMatchObject({ code: 'P2002' })
    const turn = await makeTurn(agentId, '4.4', 'w-c7-5')
    await prisma.agentTurn.update({ where: { id: turn.id }, data: { jobId: job.id } })
    await prisma.agentJob.delete({ where: { id: job.id } })
    expect((await prisma.agentTurn.findUniqueOrThrow({ where: { id: turn.id } })).jobId).toBeNull()
  })
})
