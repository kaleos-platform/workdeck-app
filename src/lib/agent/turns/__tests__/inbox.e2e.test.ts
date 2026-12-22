/** 수신함 e2e — 실 DB. Slack HTTP·LLM 은 대역. */
import { prisma } from '@/lib/prisma'
import { pendingInboxIds, processInbox, recordInboxEvent } from '../inbox'
import { loadChannelDefaultAgentId } from '../gate'
import type { InboundEvent } from '../inbound'

jest.mock('@/lib/slack/client', () => ({
  slackGet: jest.fn(async () => ({ ok: true, messages: [] })),
  slackApi: jest.fn(async () => ({ ok: true, ts: '9.9' })),
  postMessage: jest.fn(async () => ({ ok: true })),
  getBotId: jest.fn(async () => null),
}))
jest.mock('@/lib/slack/token-crypto', () => ({ decryptBotToken: () => 'xoxb-test' }))
jest.mock('@/lib/agent/llm/agent-loop', () => ({
  runAgentLoop: jest.fn(async () => ({
    text: '안녕하세요',
    usage: { inputTokens: 1, outputTokens: 1 },
    model: 'm',
  })),
}))
jest.mock('../gate', () => ({
  ...jest.requireActual('../gate'),
  loadChannelDefaultAgentId: jest.fn(jest.requireActual('../gate').loadChannelDefaultAgentId),
}))

const RUN = Boolean(process.env.DATABASE_URL)
const d = RUN ? describe : describe.skip

const SPACE_ID = 'e2e00000-0000-4000-8000-0000000000cb'
const USER_ID = 'e2e00000-0000-4000-8000-0000000000cc'
const AGENT_ID = 'e2einboxagent00000000cb'
const TEAM = 'T_E2E_INBOX'
const dl = () => ({ endsAt: Date.now() + 280_000 })
const ev: InboundEvent = {
  teamId: TEAM,
  kind: 'message',
  channel: 'C_E2E_INBOX',
  user: 'U_E2E_INBOX',
  text: '에밀리야 안녕',
  ts: '100.001',
}

d('SlackEventInbox (실 DB)', () => {
  const cleanup = async () => {
    await prisma.slackEventInbox.deleteMany({ where: { teamId: TEAM } })
    await prisma.agentTurn.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.spaceSlackChannel.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.slackInstallation.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.spaceAgent.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.spaceMember.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.agentConversation.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.space.deleteMany({ where: { id: SPACE_ID } })
    await prisma.user.deleteMany({ where: { id: USER_ID } })
  }

  beforeAll(async () => {
    await cleanup()
    await prisma.user.create({
      data: { id: USER_ID, email: 'e2e-inbox@throwaway.test', name: 'I' },
    })
    await prisma.space.create({ data: { id: SPACE_ID, name: 'E2E Inbox', type: 'PERSONAL' } })
    await prisma.spaceMember.create({
      data: { spaceId: SPACE_ID, userId: USER_ID, role: 'MEMBER', slackUserId: ev.user },
    })
    await prisma.spaceAgent.create({
      data: {
        id: AGENT_ID,
        spaceId: SPACE_ID,
        name: '에밀리',
        kind: 'agent',
        scopes: [],
        callWord: '에밀리',
        executor: 'workdeck',
      },
    })
    await prisma.slackInstallation.create({
      data: {
        spaceId: SPACE_ID,
        teamId: TEAM,
        botUserId: 'UBOT',
        botToken: 'x',
        botTokenIv: 'x',
        scope: 'chat:write,channels:history',
        installedBy: USER_ID,
      },
    })
    await prisma.spaceSlackChannel.create({
      data: { spaceId: SPACE_ID, channelId: ev.channel, kind: 'agent' },
    })
  })
  afterAll(async () => {
    await cleanup()
    await prisma.$disconnect()
  })

  it('같은 event_id 두 번 기록 → 행 하나', async () => {
    const a = await recordInboxEvent({
      eventId: 'Ev_dup',
      teamId: TEAM,
      kind: 'message',
      event: ev,
    })
    const b = await recordInboxEvent({
      eventId: 'Ev_dup',
      teamId: TEAM,
      kind: 'message',
      event: ev,
    })
    expect(a.inserted).toBe(true)
    expect(b).toEqual({ id: a.id, inserted: false })
    expect(await prisma.slackEventInbox.count({ where: { eventId: 'Ev_dup' } })).toBe(1)
  })

  it('handleInbound 가 createTurn 전에 throw → RECEIVED(attempts 1) → pendingInboxIds 포함 → 재처리로 작업 생성', async () => {
    const { id } = await recordInboxEvent({
      eventId: 'Ev_retry',
      teamId: TEAM,
      kind: 'message',
      event: { ...ev, ts: '200.002' },
    })
    ;(loadChannelDefaultAgentId as jest.Mock).mockRejectedValueOnce(new Error('transient'))
    await processInbox(id, dl())
    const first = await prisma.slackEventInbox.findUniqueOrThrow({ where: { id } })
    expect(first).toMatchObject({ status: 'RECEIVED', attempts: 1 })
    expect(await prisma.agentTurn.count({ where: { spaceId: SPACE_ID } })).toBe(0)

    // 60초 유예가 지나야 크론이 집는다
    expect(await pendingInboxIds(10)).not.toContain(id)
    await prisma.slackEventInbox.update({
      where: { id },
      data: { createdAt: new Date(Date.now() - 120_000) },
    })
    expect(await pendingInboxIds(10)).toContain(id)

    await processInbox(id, dl())
    const done = await prisma.slackEventInbox.findUniqueOrThrow({ where: { id } })
    expect(done).toMatchObject({ status: 'DONE', attempts: 2 })
    const turns = await prisma.agentTurn.findMany({ where: { spaceId: SPACE_ID } })
    expect(turns).toHaveLength(1)
    expect(turns[0]).toMatchObject({ messageTs: '200.002', status: 'DONE', agentId: AGENT_ID })
  })

  it('3회 실패하면 FAILED, lease 만료 PROCESSING 은 다시 집힌다', async () => {
    const { id } = await recordInboxEvent({
      eventId: 'Ev_fail',
      teamId: TEAM,
      kind: 'message',
      event: { ...ev, ts: '300.003' },
    })
    for (let i = 0; i < 3; i++) {
      ;(loadChannelDefaultAgentId as jest.Mock).mockRejectedValueOnce(new Error('x'))
      await processInbox(id, dl())
    }
    expect((await prisma.slackEventInbox.findUniqueOrThrow({ where: { id } })).status).toBe(
      'FAILED'
    )

    const r = await recordInboxEvent({
      eventId: 'Ev_lease',
      teamId: TEAM,
      kind: 'message',
      event: ev,
    })
    await prisma.slackEventInbox.update({
      where: { id: r.id },
      data: { status: 'PROCESSING', leaseUntil: new Date(Date.now() - 1000) },
    })
    expect(await pendingInboxIds(10)).toContain(r.id)
  })

  it('lease 만료 PROCESSING 이 시도 3회에 도달 → 다시 집지 않고 FAILED 로 닫는다', async () => {
    const r = await recordInboxEvent({
      eventId: 'Ev_exhausted',
      teamId: TEAM,
      kind: 'message',
      event: { ...ev, ts: '400.004' },
    })
    await prisma.slackEventInbox.update({
      where: { id: r.id },
      data: { status: 'PROCESSING', attempts: 3, leaseUntil: new Date(Date.now() - 1000) },
    })
    expect(await pendingInboxIds(10)).not.toContain(r.id)
    await processInbox(r.id, dl())
    const row = await prisma.slackEventInbox.findUniqueOrThrow({ where: { id: r.id } })
    expect(row).toMatchObject({ status: 'FAILED', attempts: 3 })
    expect(await prisma.agentTurn.count({ where: { messageTs: '400.004' } })).toBe(0)
  })
})
