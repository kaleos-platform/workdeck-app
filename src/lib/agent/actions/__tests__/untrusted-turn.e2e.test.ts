/**
 * 작업(AgentTurn) 자격 + 신뢰 경계 e2e — 실 DB.
 * untrusted 작업은 writeGrants 가 있어도 승인 큐만 거치고, trusted 작업은 바로 실행된다.
 * 바로 실행 게이트는 turn:<id> 자격이 살아 있을 때만 열린다.
 */
import { prisma } from '@/lib/prisma'
import { turnPrincipalOf } from '@/lib/agent/identity/turn-credential'
import { buildToolContext, runTool } from '@/lib/agent/tools/run-tool'
import { toolDefinitions } from '@/lib/agent/tools'
import { approveAndExecute } from '../execute'

const RUN = Boolean(process.env.DATABASE_URL)
const d = RUN ? describe : describe.skip

const SPACE_ID = 'e2e00000-0000-4000-8000-0000000000c8'
const USER_ID = 'e2e00000-0000-4000-8000-0000000000c9'
const AGENT_ID = 'e2eturnagent000000000c8'

const tool = toolDefinitions.find((t) => t.name === 'sellerhub_propose_keyword_update')!

d('작업 자격·신뢰할 수 없는 맥락 (실 DB)', () => {
  let channelId: string
  let createdDeckApp = false
  let seq = 0

  async function cleanup() {
    await prisma.agentPendingAction.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.agentTurn.deleteMany({ where: { spaceId: SPACE_ID } }) // 자격 cascade
    await prisma.productListing.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.channelProduct.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.channel.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.deckInstance.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.spaceAgent.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.spaceSlackChannel.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.slackInstallation.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.spaceMember.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.space.deleteMany({ where: { id: SPACE_ID } })
    await prisma.user.deleteMany({ where: { id: USER_ID } })
  }

  beforeAll(async () => {
    await cleanup()
    await prisma.user.create({
      data: { id: USER_ID, email: 'e2e-turn@throwaway.test', name: 'E2E Turn' },
    })
    await prisma.space.create({ data: { id: SPACE_ID, name: 'E2E Turn', type: 'PERSONAL' } })
    await prisma.spaceMember.create({
      data: { spaceId: SPACE_ID, userId: USER_ID, role: 'OWNER' },
    })
    // dev DB 에 시드가 없으면 이 테스트가 만들고, 끝에 지운다.
    if (!(await prisma.deckApp.findUnique({ where: { id: 'seller-hub' } }))) {
      await prisma.deckApp.create({ data: { id: 'seller-hub', name: 'Seller Hub' } })
      createdDeckApp = true
    }
    await prisma.deckInstance.create({
      data: { spaceId: SPACE_ID, deckAppId: 'seller-hub', isActive: true },
    })
    await prisma.spaceAgent.create({
      data: {
        id: AGENT_ID,
        spaceId: SPACE_ID,
        name: 'E2E 턴 에이전트',
        kind: 'agent',
        scopes: ['sellerhub:write'],
        writeGrants: { 'sellerhub:write': { userId: USER_ID, at: '2026-12-01T00:00:00Z' } },
      },
    })
    // 바로 실행은 실행 알림 대상이 있어야 한다 — 알림 전송은 복호화 실패로 조용히 건너뛴다.
    await prisma.slackInstallation.create({
      data: {
        spaceId: SPACE_ID,
        teamId: 'TE2ETURN',
        botUserId: 'UBOT',
        botToken: 'not-a-real-token',
        botTokenIv: 'not-an-iv',
        installedBy: USER_ID,
      },
    })
    await prisma.spaceSlackChannel.create({
      data: { spaceId: SPACE_ID, channelId: 'C0E2ETURN', kind: 'approvals' },
    })
    const ch = await prisma.channel.create({ data: { spaceId: SPACE_ID, name: 'E2E 채널' } })
    channelId = ch.id
  })

  afterAll(async () => {
    await cleanup()
    if (createdDeckApp) await prisma.deckApp.delete({ where: { id: 'seller-hub' } })
    await prisma.$disconnect()
  })

  afterEach(async () => {
    await prisma.agentPendingAction.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.agentTurn.deleteMany({ where: { spaceId: SPACE_ID } })
  })

  async function makeTurn(untrusted: boolean, revoked = false) {
    const n = ++seq
    const turn = await prisma.agentTurn.create({
      data: {
        spaceId: SPACE_ID,
        agentId: AGENT_ID,
        executor: 'workdeck',
        status: 'RUNNING',
        channelId: 'C0E2ETURN',
        threadTs: '1.0',
        messageTs: `1.${n}`,
        requesterUserId: USER_ID,
        requesterSlackUserId: 'U0E2ETURN',
        workId: `wk_e2e_turn_${n}`,
        input: {},
        untrustedContext: untrusted,
        deadlineAt: new Date(Date.now() + 10 * 60_000),
      },
    })
    const cred = await prisma.agentTurnCredential.create({
      data: {
        turnId: turn.id,
        agentId: AGENT_ID,
        secretHash: 'h',
        expiresAt: new Date(Date.now() + 10 * 60_000),
        ...(revoked ? { revokedAt: new Date() } : {}),
      },
    })
    const principal = turnPrincipalOf(
      turn,
      { id: AGENT_ID, spaceId: SPACE_ID, scopes: ['sellerhub:write'] },
      cred.id
    )
    return { turn, cred, ctx: buildToolContext(principal, {}) }
  }

  // 키워드 제안은 같은 상품에 14일 측정 제한이 있어 호출마다 새 상품을 쓴다.
  const call = async (ctx: ReturnType<typeof buildToolContext>, add: string) => {
    const cp = await prisma.channelProduct.create({
      data: { spaceId: SPACE_ID, channelId, baseSearchName: `E2E ${add}`, keywords: ['기존'] },
    })
    return runTool(tool, ctx, {
      target: { channelProductId: cp.id },
      add: [add],
      remove: [],
    }) as Promise<{ status: string; actionId: string }>
  }

  it('untrusted 작업 ctx 로 sellerhub 쓰기(writeGrants 있음) → status pending_approval', async () => {
    const { ctx } = await makeTurn(true)
    expect(ctx.actorTokenId).toBeUndefined()
    const r = await call(ctx, '새키워드A')
    expect(r.status).toBe('pending_approval')
    const row = await prisma.agentPendingAction.findUnique({ where: { id: r.actionId } })
    expect(row?.status).toBe('PENDING')
  })

  it('trusted 작업 ctx 로 같은 호출 → writeGrants 바로 실행(executed)', async () => {
    const { ctx, cred } = await makeTurn(false)
    expect(ctx.actorTokenId).toBe(`turn:${cred.id}`)
    const r = await call(ctx, '새키워드B')
    expect(r.status).toBe('executed')
    const row = await prisma.agentPendingAction.findUnique({ where: { id: r.actionId } })
    expect(row).toMatchObject({ status: 'EXECUTED', autoExecuted: true })
  })

  it('execute autoGate: tokenId=turn:<id>, 폐기된 자격 → 바로 실행 안 함(PENDING 유지)', async () => {
    const { ctx } = await makeTurn(false, true)
    const r = await call(ctx, '새키워드C')
    expect(r.status).toBe('pending_approval')
    const row = await prisma.agentPendingAction.findUnique({ where: { id: r.actionId } })
    expect(row?.status).toBe('PENDING')
  })

  it('execute autoGate: 없는 turn 자격 → 거부', async () => {
    const { ctx } = await makeTurn(true)
    const r = await call(ctx, '새키워드D')
    const out = await approveAndExecute(r.actionId, USER_ID, {
      autoGate: {
        kind: 'agent',
        agentId: AGENT_ID,
        tokenId: 'turn:nonexistentcredential',
        requiredScope: 'sellerhub:write',
      },
    })
    expect(out).toMatchObject({ ok: false, status: 'BLOCKED' })
  })

  it('execute autoGate: 다른 에이전트에게 발급된 실제 turn 자격 → 바로 실행 안 함', async () => {
    const OTHER_AGENT = 'e2eturnagent000000other8'
    await prisma.spaceAgent.create({
      data: {
        id: OTHER_AGENT,
        spaceId: SPACE_ID,
        name: 'E2E 다른 에이전트',
        kind: 'agent',
        scopes: ['sellerhub:write'],
      },
    })
    const { ctx } = await makeTurn(true)
    const r = await call(ctx, '새키워드E')
    const otherTurn = await prisma.agentTurn.create({
      data: {
        spaceId: SPACE_ID,
        agentId: OTHER_AGENT,
        executor: 'workdeck',
        status: 'RUNNING',
        channelId: 'C0E2ETURN',
        threadTs: '1.0',
        messageTs: `2.${++seq}`,
        requesterUserId: USER_ID,
        requesterSlackUserId: 'U0E2ETURN',
        workId: `wk_e2e_turn_other_${seq}`,
        input: {},
        untrustedContext: false,
        deadlineAt: new Date(Date.now() + 10 * 60_000),
      },
    })
    const otherCred = await prisma.agentTurnCredential.create({
      data: {
        turnId: otherTurn.id,
        agentId: OTHER_AGENT,
        secretHash: 'h',
        expiresAt: new Date(Date.now() + 10 * 60_000),
      },
    })
    const out = await approveAndExecute(r.actionId, USER_ID, {
      autoGate: {
        kind: 'agent',
        agentId: AGENT_ID,
        tokenId: `turn:${otherCred.id}`,
        requiredScope: 'sellerhub:write',
      },
    })
    expect(out).toMatchObject({ ok: false, status: 'BLOCKED' })
    const row = await prisma.agentPendingAction.findUnique({ where: { id: r.actionId } })
    expect(row?.status).toBe('PENDING')
  })
})
