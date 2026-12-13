// @jest-environment node
// runTool의 감사 기록(ToolAuditLog)은 이 테스트의 관심 밖 — DB 없이 통과하도록 대체한다.
jest.mock('@/lib/agent/audit', () => ({
  AUDIT_UNAVAILABLE: '감사 기록을 남길 수 없어 실행하지 않았습니다',
  startToolAudit: async () => 'aud_test',
  finishToolAudit: async () => undefined,
  maskSecrets: (s: string) => s,
}))
import { routeAgentMessage } from '../router'
import { toolDefinitions } from '@/lib/agent/tools'
import { checkAndIncrementUsage } from '../llm/usage'
import { recordResponseUsage } from '../llm/usage'
import { runAgentLoop } from '../llm/agent-loop'
import { loadConversation, appendConversation } from '../llm/conversation'
import { prisma } from '@/lib/prisma'

// tool 레지스트리를 통제 가능한 스텁으로 대체. execute를 감시해 정형 명령이
// 올바른 tool을 부르는지 검증한다.
jest.mock('@/lib/agent/tools', () => {
  const { z } = jest.requireActual<typeof import('zod')>('zod')
  // runTool이 inputSchema로 입력을 거르므로(모르는 키 제거) 검증하는 인자는 스키마에 둔다.
  const mk = (name: string, mode: 'read' | 'write' = 'read') => ({
    name,
    description: name,
    inputSchema: { campaignId: z.string().optional() },
    mode,
    execute: jest.fn(async () => ({ ok: true, tool: name })),
  })
  const defs = [
    mk('whoami'),
    mk('ads_get_kpi'),
    mk('ads_list_campaigns'),
    mk('ads_get_campaign'),
    mk('ads_get_inefficient_keywords'),
    mk('ads_get_latest_report'),
    mk('ads_trigger_analysis', 'write'),
  ]
  return { toolDefinitions: defs }
})

jest.mock('../llm/usage', () => ({
  checkAndIncrementUsage: jest.fn(),
  recordResponseUsage: jest.fn(async () => true),
}))
jest.mock('../llm/agent-loop', () => ({
  runAgentLoop: jest.fn(),
}))
jest.mock('../llm/conversation', () => ({
  loadConversation: jest.fn(async () => []),
  appendConversation: jest.fn(async () => {}),
}))
jest.mock('@/lib/prisma', () => ({
  prisma: {
    spaceAgentSetting: { findUnique: jest.fn() },
    agentPendingAction: { findMany: jest.fn() },
    spaceMember: { findFirst: jest.fn() },
  },
}))

const mockUsage = checkAndIncrementUsage as jest.Mock
const mockLoop = runAgentLoop as jest.Mock
const mockLoad = loadConversation as jest.Mock
const mockAppend = appendConversation as jest.Mock
const mockPrisma = prisma as unknown as {
  spaceAgentSetting: { findUnique: jest.Mock }
  agentPendingAction: { findMany: jest.Mock }
  spaceMember: { findFirst: jest.Mock }
}

// 특정 tool의 execute mock을 이름으로 꺼낸다.
function toolExec(name: string): jest.Mock {
  const def = toolDefinitions.find((d) => d.name === name)!
  return def.execute as unknown as jest.Mock
}

const baseArgs = {
  spaceId: 'space-1',
  requesterSlackUserId: 'U123',
  channelId: 'C1',
  threadTs: 'T1',
}

describe('routeAgentMessage — 정형 명령 매칭', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockPrisma.spaceAgentSetting.findUnique.mockResolvedValue(null)
    mockPrisma.agentPendingAction.findMany.mockResolvedValue([])
    mockUsage.mockResolvedValue({ allowed: true })
    mockLoop.mockResolvedValue({
      text: 'LLM 응답',
      usage: { inputTokens: 10, outputTokens: 5 },
      model: 'claude-x',
    })
  })

  test('"상태" → ads_get_kpi 직접 실행, LLM 미호출', async () => {
    const r = await routeAgentMessage({ ...baseArgs, text: '상태' })
    expect(toolExec('ads_get_kpi')).toHaveBeenCalledTimes(1)
    // 도구는 내장 에이전트 컨텍스트(이 Space, actor=system)로 실행된다.
    expect(toolExec('ads_get_kpi')).toHaveBeenCalledWith(
      expect.objectContaining({
        spaceId: 'space-1',
        actor: { type: 'system', id: 'workdeck-agent' },
        requesterSlackUserId: 'U123',
      }),
      expect.anything()
    )
    expect(mockLoop).not.toHaveBeenCalled()
    expect(r.text).toContain('KPI')
  })

  test('"캠페인 목록" → ads_list_campaigns (상세보다 우선)', async () => {
    await routeAgentMessage({ ...baseArgs, text: '캠페인 목록' })
    expect(toolExec('ads_list_campaigns')).toHaveBeenCalled()
    expect(toolExec('ads_get_campaign')).not.toHaveBeenCalled()
    expect(mockLoop).not.toHaveBeenCalled()
  })

  test('"캠페인 여름세일" → list 후 상세 조회 (식별자=id)', async () => {
    toolExec('ads_list_campaigns').mockResolvedValueOnce({
      campaigns: [{ id: 'c-9', name: '여름세일', displayName: '여름세일' }],
    })
    toolExec('ads_get_campaign').mockResolvedValueOnce({
      campaign: { displayName: '여름세일' },
      metricSeries: [{ adCost: 1000, totalRevenue: 3000 }],
    })
    await routeAgentMessage({ ...baseArgs, text: '캠페인 여름세일' })
    // 상세 tool에 list의 id가 campaignId로 전달됐는지.
    expect(toolExec('ads_get_campaign')).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ campaignId: 'c-9' })
    )
    expect(mockLoop).not.toHaveBeenCalled()
  })

  test('"비효율" → ads_get_inefficient_keywords (첫 캠페인 id 사용)', async () => {
    toolExec('ads_list_campaigns').mockResolvedValueOnce({ campaigns: [{ id: 'c-1' }] })
    toolExec('ads_get_inefficient_keywords').mockResolvedValueOnce({ items: [] })
    await routeAgentMessage({ ...baseArgs, text: '비효율 키워드 알려줘' })
    expect(toolExec('ads_get_inefficient_keywords')).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ campaignId: 'c-1' })
    )
    expect(mockLoop).not.toHaveBeenCalled()
  })

  test('"분석" → ads_trigger_analysis (write, 승인 안내)', async () => {
    toolExec('ads_trigger_analysis').mockResolvedValueOnce({
      status: 'pending_approval',
      approvalUrl: 'https://x/approvals?action=a1',
    })
    const r = await routeAgentMessage({ ...baseArgs, text: '분석 실행' })
    expect(toolExec('ads_trigger_analysis')).toHaveBeenCalled()
    expect(r.text).toContain('승인')
    expect(mockLoop).not.toHaveBeenCalled()
  })

  test('"리포트" → ads_get_latest_report', async () => {
    await routeAgentMessage({ ...baseArgs, text: '리포트 보여줘' })
    expect(toolExec('ads_get_latest_report')).toHaveBeenCalled()
    expect(mockLoop).not.toHaveBeenCalled()
  })

  test('"태스크" → 승인 대기 목록 조회(AgentPendingAction), LLM 미호출', async () => {
    await routeAgentMessage({ ...baseArgs, text: '태스크' })
    expect(mockPrisma.agentPendingAction.findMany).toHaveBeenCalled()
    expect(mockLoop).not.toHaveBeenCalled()
  })

  test('"승인 abc123" → 직접 승인 금지 안내, tool 미실행', async () => {
    const r = await routeAgentMessage({ ...baseArgs, text: '승인 abc123' })
    expect(r.text).toContain('승인 버튼')
    expect(mockLoop).not.toHaveBeenCalled()
  })

  test('"도움" → 정적 도움말, LLM 미호출', async () => {
    const r = await routeAgentMessage({ ...baseArgs, text: '도움' })
    expect(r.text).toContain('명령 안내')
    expect(mockLoop).not.toHaveBeenCalled()
  })
})

describe('routeAgentMessage — LLM 폴백', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockPrisma.spaceAgentSetting.findUnique.mockResolvedValue(null)
    mockUsage.mockResolvedValue({ allowed: true })
    mockLoad.mockResolvedValue([])
    mockLoop.mockResolvedValue({
      text: 'LLM 응답',
      usage: { inputTokens: 10, outputTokens: 5 },
      model: 'claude-x',
    })
  })

  test('미매칭 자연어 → LLM 루프 진입 + 대화 저장', async () => {
    const r = await routeAgentMessage({ ...baseArgs, text: '이번 달 지출이 얼마야?' })
    expect(mockLoop).toHaveBeenCalledTimes(1)
    expect(mockLoop.mock.calls[0][0].ctx).toMatchObject({
      spaceId: 'space-1',
      requesterSlackUserId: 'U123',
    })
    expect(mockAppend).toHaveBeenCalled()
    // 내장 봇도 응답별로 기록한다: 루프가 onUsage 를 부르면 작업 id 기반 멱등 키로 기록한다.
    const loopArgs = mockLoop.mock.calls[0][0]
    await expect(
      loopArgs.onUsage({ index: 1, inputTokens: 10, outputTokens: 5, model: 'claude-x' })
    ).resolves.toBe('continue')
    expect(recordResponseUsage as jest.Mock).toHaveBeenCalledWith(undefined, {
      spaceId: 'space-1',
      idempotencyKey: `work:${loopArgs.ctx.workId}:resp:1`,
      model: 'claude-x',
      actor: loopArgs.ctx.actor,
      requesterUserId: loopArgs.ctx.requesterUserId,
      workId: loopArgs.ctx.workId,
      inputTokens: 10,
      outputTokens: 5,
    })
    expect(mockLoop.mock.calls[0][0].ctx.workId).toBeTruthy()
    expect(r.text).toBe('LLM 응답')
  })

  test('사용량 기록이 한 번 실패하면 재시도하고, 계속 실패하면 onUsage 가 던진다', async () => {
    await routeAgentMessage({ ...baseArgs, text: '이번 달 지출이 얼마야?' })
    const onUsage = mockLoop.mock.calls[0][0].onUsage
    const u = { index: 1, inputTokens: 1, outputTokens: 1, model: 'm' }
    const rec = recordResponseUsage as jest.Mock
    rec.mockClear()
    rec.mockRejectedValueOnce(new Error('db'))
    await expect(onUsage(u)).resolves.toBe('continue')
    expect(rec).toHaveBeenCalledTimes(2)
    rec.mockClear()
    rec.mockRejectedValue(new Error('db'))
    await expect(onUsage(u)).rejects.toThrow('db')
    expect(rec).toHaveBeenCalledTimes(2)
    rec.mockResolvedValue(true)
  })

  test('Slack 발신자가 이 Space 구성원이면 요청자 User.id로 기록한다', async () => {
    mockPrisma.spaceMember.findFirst.mockResolvedValue({ userId: 'u-bit' })
    await routeAgentMessage({ ...baseArgs, text: '이번 달 지출이 얼마야?' })
    expect(mockPrisma.spaceMember.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { spaceId: 'space-1', slackUserId: 'U123' } })
    )
    expect(mockLoop.mock.calls[0][0].ctx).toMatchObject({
      actor: { type: 'system', id: 'workdeck-agent' },
      requesterUserId: 'u-bit',
      requesterSlackUserId: 'U123',
    })
  })

  test('구성원이 아닌 발신자(Slack Connect 외부 등) → 요청자 null, 원문 ID만, 권한 변화 없음', async () => {
    mockPrisma.spaceMember.findFirst.mockResolvedValue(null)
    await routeAgentMessage({
      ...baseArgs,
      requesterSlackUserId: 'UEXT9',
      text: '이번 달 지출이 얼마야?',
    })
    const ctx = mockLoop.mock.calls[0][0].ctx
    expect(ctx).toMatchObject({ requesterUserId: null, requesterSlackUserId: 'UEXT9' })
    // 구성원 세션이 아니라 내장 에이전트(system)로 남는다 — 쓰기 도구는 승인 큐만 거친다.
    expect(ctx.actor).toEqual({ type: 'system', id: 'workdeck-agent' })
  })

  test('SpaceAgent 비활성 → LLM 미호출, 안내 텍스트', async () => {
    mockPrisma.spaceAgentSetting.findUnique.mockResolvedValue({ isActive: false })
    const r = await routeAgentMessage({ ...baseArgs, text: '아무 질문' })
    expect(mockLoop).not.toHaveBeenCalled()
    expect(r.text).toContain('비활성화')
  })

  test('일일 한도 초과 → LLM 미호출, 사유 안내', async () => {
    mockUsage.mockResolvedValue({ allowed: false, reason: '한도 초과' })
    const r = await routeAgentMessage({ ...baseArgs, text: '아무 질문' })
    expect(mockLoop).not.toHaveBeenCalled()
    expect(r.text).toContain('한도 초과')
  })
})
