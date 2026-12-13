/**
 * 도구 호출마다 재검증 e2e — 실 DB.
 * 작업 자격(ctx.turnId) 호출은 호출 시점의 턴·에이전트·요청자 역할로 scope 를 다시 계산한다.
 */
import { prisma } from '@/lib/prisma'
import { turnPrincipalOf } from '@/lib/agent/identity/turn-credential'
import { buildToolContext, runTool } from '../run-tool'
import type { ToolDefinition } from '../types'

const RUN = Boolean(process.env.DATABASE_URL)
const d = RUN ? describe : describe.skip

const SPACE_ID = 'e2e00000-0000-4000-8000-0000000000f1'
const USER_ID = 'e2e00000-0000-4000-8000-0000000000f2'
const AGENT_ID = 'e2erevalagent0000000f1'
const AGENT_SCOPES = ['secret:read' as const, 'sellerhub:read' as const, 'sellerhub:write' as const]

const execute = jest.fn(async () => ({ ok: true }))
const readSecret: ToolDefinition = {
  name: 'e2e_secret_read',
  description: '',
  inputSchema: {},
  mode: 'read',
  scope: 'secret:read',
  execute,
}
const readPlain: ToolDefinition = { ...readSecret, name: 'e2e_plain_read', scope: 'sellerhub:read' }
const directWrite: ToolDefinition = {
  ...readSecret,
  name: 'e2e_direct_write',
  mode: 'write',
  scope: null,
  directWrite: true,
}

d('도구 호출마다 턴 재검증 (실 DB)', () => {
  let seq = 0

  const cleanup = async () => {
    await prisma.toolAuditLog.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.agentTurn.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.spaceAgent.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.spaceMember.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.space.deleteMany({ where: { id: SPACE_ID } })
    await prisma.user.deleteMany({ where: { id: USER_ID } })
  }

  beforeAll(async () => {
    await cleanup()
    await prisma.user.create({
      data: { id: USER_ID, email: 'e2e-reval@throwaway.test', name: 'R' },
    })
    await prisma.space.create({ data: { id: SPACE_ID, name: 'E2E Reval', type: 'PERSONAL' } })
    await prisma.spaceAgent.create({
      data: {
        id: AGENT_ID,
        spaceId: SPACE_ID,
        name: 'E2E 재검증',
        kind: 'agent',
        scopes: AGENT_SCOPES,
      },
    })
  })
  afterAll(async () => {
    await cleanup()
    await prisma.$disconnect()
  })
  beforeEach(async () => {
    execute.mockClear()
    delete process.env.AGENT_ROLE_CEILING
    await prisma.spaceMember.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.spaceMember.create({ data: { spaceId: SPACE_ID, userId: USER_ID, role: 'ADMIN' } })
    await prisma.agentTurn.deleteMany({ where: { spaceId: SPACE_ID } })
  })
  afterEach(() => {
    delete process.env.AGENT_ROLE_CEILING
  })

  async function makeTurn() {
    const n = ++seq
    const turn = await prisma.agentTurn.create({
      data: {
        spaceId: SPACE_ID,
        agentId: AGENT_ID,
        executor: 'workdeck',
        status: 'RUNNING',
        channelId: 'C0E2EREVAL',
        threadTs: '1.0',
        messageTs: `1.${n}`,
        requesterUserId: USER_ID,
        requesterSlackUserId: 'U0E2EREVAL',
        workId: `wk_e2e_reval_${n}`,
        input: {},
        untrustedContext: false,
        deadlineAt: new Date(Date.now() + 10 * 60_000),
      },
    })
    const ctx = buildToolContext(
      turnPrincipalOf(turn, { id: AGENT_ID, spaceId: SPACE_ID, scopes: [...AGENT_SCOPES] }, 'cred'),
      {}
    )
    return { turn, ctx }
  }

  const auditOutcomes = async (tool: string) =>
    (await prisma.toolAuditLog.findMany({ where: { spaceId: SPACE_ID, tool } })).map(
      (r) => r.outcome
    )

  it('같은 ctx 로 첫 호출은 통과한다', async () => {
    const { ctx } = await makeTurn()
    expect(ctx.turnId).toBeTruthy()
    await expect(runTool(readSecret, ctx, {})).resolves.toEqual({ ok: true })
    expect(await auditOutcomes('e2e_secret_read')).toEqual(['ok'])
  })

  it('요청자를 MEMBER 로 강등하면 secret:read 도구가 거부된다(플래그 켬), 비밀값 아닌 도구는 통과', async () => {
    process.env.AGENT_ROLE_CEILING = '1'
    const { ctx } = await makeTurn()
    await expect(runTool(readSecret, ctx, {})).resolves.toEqual({ ok: true })
    await prisma.spaceMember.updateMany({
      where: { spaceId: SPACE_ID, userId: USER_ID },
      data: { role: 'MEMBER' },
    })
    await expect(runTool(readSecret, ctx, {})).rejects.toThrow('권한(scope)이 없습니다')
    await expect(runTool(readPlain, ctx, {})).resolves.toEqual({ ok: true })
    expect(await auditOutcomes('e2e_secret_read')).toEqual(expect.arrayContaining(['ok', 'denied']))
  })

  it('플래그가 꺼져 있으면 강등돼도 scope 는 그대로다', async () => {
    const { ctx } = await makeTurn()
    await prisma.spaceMember.updateMany({
      where: { spaceId: SPACE_ID, userId: USER_ID },
      data: { role: 'MEMBER' },
    })
    await expect(runTool(readSecret, ctx, {})).resolves.toEqual({ ok: true })
  })

  it('구성원에서 제거하면 읽기 도구가 거부된다(플래그 없이도)', async () => {
    const { ctx } = await makeTurn()
    await expect(runTool(readPlain, ctx, {})).resolves.toEqual({ ok: true })
    await prisma.spaceMember.deleteMany({ where: { spaceId: SPACE_ID, userId: USER_ID } })
    await expect(runTool(readPlain, ctx, {})).rejects.toThrow('작업이 끝났거나 권한이 바뀌어')
    expect(await auditOutcomes('e2e_plain_read')).toEqual(expect.arrayContaining(['denied']))
  })

  it('턴을 FAILED 로 바꾸면 directWrite 도구가 거부된다', async () => {
    const { turn, ctx } = await makeTurn()
    await expect(runTool(directWrite, ctx, {})).resolves.toEqual({ ok: true })
    await prisma.agentTurn.update({ where: { id: turn.id }, data: { status: 'FAILED' } })
    execute.mockClear()
    await expect(runTool(directWrite, ctx, {})).rejects.toThrow('작업이 끝났거나 권한이 바뀌어')
    expect(execute).not.toHaveBeenCalled()
    expect(await auditOutcomes('e2e_direct_write')).toEqual(['ok', 'denied'])
  })

  it('Job 이 CANCELED 이면(턴은 RUNNING 그대로) directWrite 도구가 거부된다', async () => {
    const { turn, ctx } = await makeTurn()
    const job = await prisma.agentJob.create({
      data: {
        spaceId: SPACE_ID,
        requesterUserId: USER_ID,
        channelId: 'C0E2EREVAL',
        threadTs: '1.0',
        messageTs: `job.${turn.id}`,
        assignedAgentId: AGENT_ID,
      },
    })
    await prisma.agentTurn.update({ where: { id: turn.id }, data: { jobId: job.id } })
    await expect(runTool(directWrite, ctx, {})).resolves.toEqual({ ok: true })
    await prisma.agentJob.update({ where: { id: job.id }, data: { status: 'CANCELED' } })
    execute.mockClear()
    await expect(runTool(directWrite, ctx, {})).rejects.toThrow('작업이 끝났거나 권한이 바뀌어')
    expect(execute).not.toHaveBeenCalled()
    expect((await auditOutcomes('e2e_direct_write')).slice(-2)).toEqual(['ok', 'denied'])
    await prisma.agentTurn.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.agentJob.deleteMany({ where: { spaceId: SPACE_ID } })
  })

  it('에이전트를 비활성으로 바꾸면 거부된다', async () => {
    const { ctx } = await makeTurn()
    await prisma.spaceAgent.update({ where: { id: AGENT_ID }, data: { status: 'DISABLED' } })
    try {
      await expect(runTool(readPlain, ctx, {})).rejects.toThrow('작업이 끝났거나 권한이 바뀌어')
    } finally {
      await prisma.spaceAgent.update({ where: { id: AGENT_ID }, data: { status: 'ACTIVE' } })
    }
  })
})
