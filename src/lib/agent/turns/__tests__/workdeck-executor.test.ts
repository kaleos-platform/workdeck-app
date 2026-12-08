/** @jest-environment node */
import { runAndFinishTurn, runWorkdeckTurn } from '../workdeck-executor'
import type { StartedTurn } from '../queue'
import { finishTurn } from '../queue'
import { deliverReply } from '../reply'
import { loadMessengerAgents } from '../gate'
import { runAgentLoop } from '@/lib/agent/llm/agent-loop'
import { appendConversation, loadConversation } from '@/lib/agent/llm/conversation'
import { checkAndIncrementUsage, recordTokens } from '@/lib/agent/llm/usage'
import { prisma } from '@/lib/prisma'
import { downloadSlackImage } from '../context'

jest.mock('@/lib/prisma', () => ({
  prisma: { slackInstallation: { findUnique: jest.fn() }, spaceMember: { findUnique: jest.fn() } },
}))
jest.mock('@/lib/slack/token-crypto', () => ({ decryptBotToken: () => 'xoxb-test' }))
jest.mock('@/lib/agent/llm/agent-loop')
jest.mock('@/lib/agent/llm/conversation', () => ({
  loadConversation: jest.fn().mockResolvedValue([]),
  appendConversation: jest.fn(),
}))
jest.mock('@/lib/agent/llm/usage')
jest.mock('../queue', () => ({
  EXECUTOR_TIMEOUT_MS: { workdeck: 120_000 },
  TURN_TIMEOUT_NOTICE: '시간 초과 안내',
  finishTurn: jest.fn(),
}))
jest.mock('../reply', () => ({ deliverReply: jest.fn() }))
jest.mock('../gate', () => ({
  ...jest.requireActual('../gate'),
  loadMessengerAgents: jest.fn(),
}))
jest.mock('../context', () => ({
  downloadSlackImage: jest.fn(),
  formatTurnPrompt: (i: { text: string }) => i.text,
}))

const agent = {
  id: 'ag1',
  name: '에밀리',
  callWord: null,
  executor: 'workdeck' as const,
  persona: '친절하게',
  model: 'claude-x',
  iconUrl: null,
  restrictMembers: false,
  allowedUserIds: [],
  scopes: ['ads:read' as const],
}
const turn = (untrustedContext: boolean): StartedTurn => ({
  id: 'T1',
  spaceId: 'S1',
  agentId: 'ag1',
  executor: 'workdeck',
  channelId: 'C1',
  threadTs: '1.0',
  workId: 'wk_1',
  requesterUserId: 'M1',
  requesterSlackUserId: 'U1',
  input: { text: '안녕', history: [], historySource: 'none', files: [], notes: [] },
  untrustedContext,
  credentialId: 'cred1',
  credential: 'tok',
  deadlineAt: new Date(Date.now() + 150_000),
})
const dl = { endsAt: Date.now() + 280_000 }
const loop = runAgentLoop as jest.Mock

beforeEach(() => {
  jest.clearAllMocks()
  ;(checkAndIncrementUsage as jest.Mock).mockResolvedValue({ allowed: true })
  ;(prisma.spaceMember.findUnique as jest.Mock).mockResolvedValue({ id: 'sm1' })
  loop.mockResolvedValue({ text: '답변', usage: { inputTokens: 3, outputTokens: 4 }, model: 'm' })
})

describe('runWorkdeckTurn', () => {
  it.each([
    [false, 'turn:cred1'],
    [true, undefined],
  ])('ctx: untrusted=%s → actor=agent, actorTokenId=%s, 요청자·workId=작업', async (u, tokenId) => {
    const r = await runWorkdeckTurn(turn(u), agent, 'xoxb')
    expect(r).toEqual({ ok: true, text: '답변' })
    const a = loop.mock.calls[0][0]
    expect(a.ctx).toMatchObject({
      spaceId: 'S1',
      actor: { type: 'agent', id: 'ag1' },
      workId: 'wk_1',
      requesterUserId: 'M1',
      untrustedContext: u,
    })
    expect(a.ctx.actorTokenId).toBe(tokenId)
    expect(a).toMatchObject({ persona: '친절하게', model: 'claude-x' })
    expect(a.signal).toBeInstanceOf(AbortSignal)
    expect(recordTokens).toHaveBeenCalledWith(
      'S1',
      3,
      4,
      expect.objectContaining({ workId: 'wk_1' })
    )
    expect(appendConversation).toHaveBeenCalledWith(expect.objectContaining({ agentKey: 'ag1' }))
  })

  it('사용 한도 초과 → 루프 미실행, 사유 안내', async () => {
    ;(checkAndIncrementUsage as jest.Mock).mockResolvedValue({ allowed: false, reason: '한도' })
    expect(await runWorkdeckTurn(turn(false), agent, 'xoxb')).toEqual({ ok: true, text: '한도' })
    expect(loop).not.toHaveBeenCalled()
  })

  it('루프 예외 → ok:false', async () => {
    loop.mockRejectedValue(new Error('boom'))
    expect((await runWorkdeckTurn(turn(false), agent, 'xoxb')).ok).toBe(false)
  })
})

describe('runWorkdeckTurn 맥락', () => {
  it.each(['none', 'thread'] as const)(
    'historySource=%s → loadConversation 미호출, loop history=[]',
    async (src) => {
      const t = turn(false)
      t.input.historySource = src
      await runWorkdeckTurn(t, agent, 'xoxb')
      expect(loadConversation).not.toHaveBeenCalled()
      expect(loop.mock.calls[0][0].history).toEqual([])
    }
  )
})

describe('runAndFinishTurn', () => {
  it('실행 시점에 허용 목록에서 빠진 요청자 → FAILED, 루프 미실행', async () => {
    ;(loadMessengerAgents as jest.Mock).mockResolvedValue([
      { ...agent, restrictMembers: true, allowedUserIds: [] },
    ])
    ;(prisma.slackInstallation.findUnique as jest.Mock).mockResolvedValue({
      botToken: 'x',
      botTokenIv: 'x',
    })
    await runAndFinishTurn(turn(false), dl)
    expect(loop).not.toHaveBeenCalled()
    expect((finishTurn as jest.Mock).mock.calls[0][1].ok).toBe(false)
    expect(deliverReply).toHaveBeenCalled()
  })

  it('작업의 agentId 로 에이전트를 찾아 실행·기록·게시', async () => {
    ;(loadMessengerAgents as jest.Mock).mockResolvedValue([{ ...agent, id: 'other' }, agent])
    ;(prisma.slackInstallation.findUnique as jest.Mock).mockResolvedValue({
      botToken: 'x',
      botTokenIv: 'x',
    })
    await runAndFinishTurn(turn(false), dl)
    expect(finishTurn).toHaveBeenCalledWith('T1', { ok: true, text: '답변' }, '답변')
    expect(deliverReply).toHaveBeenCalledWith('T1', dl)
  })

  it('에이전트가 없거나 비활성 → FAILED + 일반 안내, 루프 미실행', async () => {
    ;(loadMessengerAgents as jest.Mock).mockResolvedValue([])
    await runAndFinishTurn(turn(false), dl)
    expect(loop).not.toHaveBeenCalled()
    expect((finishTurn as jest.Mock).mock.calls[0][1].ok).toBe(false)
    expect(deliverReply).toHaveBeenCalled()
  })

  const withInst = () =>
    (prisma.slackInstallation.findUnique as jest.Mock).mockResolvedValue({
      botToken: 'x',
      botTokenIv: 'x',
    })

  it('M3: 요청자가 더 이상 SpaceMember 가 아니면 FAILED, 루프 미실행', async () => {
    ;(loadMessengerAgents as jest.Mock).mockResolvedValue([agent])
    withInst()
    ;(prisma.spaceMember.findUnique as jest.Mock).mockResolvedValue(null)
    await runAndFinishTurn(turn(false), dl)
    expect(loop).not.toHaveBeenCalled()
    expect((finishTurn as jest.Mock).mock.calls[0][1].ok).toBe(false)
  })

  it('M7: 에이전트 executor 가 작업과 다르면 FAILED, 루프 미실행', async () => {
    ;(loadMessengerAgents as jest.Mock).mockResolvedValue([{ ...agent, executor: 'hermes' }])
    withInst()
    await runAndFinishTurn(turn(false), dl)
    expect(loop).not.toHaveBeenCalled()
    expect((finishTurn as jest.Mock).mock.calls[0][1].ok).toBe(false)
  })

  it('M1: 이미지 다운로드와 루프가 같은 신호(작업 기한 - 10초 이내)를 쓴다', async () => {
    ;(loadMessengerAgents as jest.Mock).mockResolvedValue([agent])
    withInst()
    const t = turn(false)
    t.deadlineAt = new Date(Date.now() + 40_000)
    t.input.files = [{ id: 'F1', name: 'a.png', mimetype: 'image/png', size: 1, url: 'u' }]
    ;(downloadSlackImage as jest.Mock).mockResolvedValue(null)
    await runAndFinishTurn(t, dl)
    const sig = loop.mock.calls[0][0].signal as AbortSignal
    expect((downloadSlackImage as jest.Mock).mock.calls[0][2]).toBe(sig)
    expect(sig.aborted).toBe(false)
  })

  it('M1: 남은 예산이 없으면 루프·다운로드 없이 FAILED + 시간 초과 안내', async () => {
    ;(loadMessengerAgents as jest.Mock).mockResolvedValue([agent])
    withInst()
    const t = turn(false)
    t.deadlineAt = new Date(Date.now() + 5_000)
    await runAndFinishTurn(t, dl)
    expect(loop).not.toHaveBeenCalled()
    expect(finishTurn).toHaveBeenCalledWith(
      'T1',
      expect.objectContaining({ ok: false }),
      '시간 초과 안내'
    )
  })
})
