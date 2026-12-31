/** @jest-environment node */
import { handleInbound, NOT_LINKED, type InboundEvent } from '../inbound'
import { CREDIT_EXHAUSTED, CREDIT_NOT_CONFIGURED, NOT_ALLOWED } from '../types'
import { AgentCreditExceededError } from '@/lib/agent/billing/credit-ledger'
import { resolveEventSpace } from '@/lib/slack/tenant'
import { resolveSlackMember } from '@/lib/slack/member-link'
import { routeAgentMessage } from '@/lib/agent/router'
import { getBotId, postMessage } from '@/lib/slack/client'
import { findThreadAgent, loadChannelDefaultAgentId, loadMessengerAgents } from '../gate'
import { prisma } from '@/lib/prisma'
import { fetchThreadHistory } from '../context'
import { createTurn, drainThread } from '../queue'
import { createJobWithTurn, jobsEnabledFor } from '@/lib/agent/jobs/job'
import { deliverJobCard } from '@/lib/agent/jobs/card'
import { deliverReply, postGateNotice } from '../reply'
import { loadConversation } from '@/lib/agent/llm/conversation'
const mockWithdrawn = { user: false, owner: false }
jest.mock('@/lib/account/withdrawn', () => ({
  isUserWithdrawn: async () => mockWithdrawn.user,
  isSpaceOwnerWithdrawing: async () => mockWithdrawn.owner,
}))

jest.mock('@/lib/prisma', () => ({ prisma: { agentTurn: { findMany: jest.fn() } } }))
jest.mock('@/lib/slack/tenant')
jest.mock('@/lib/slack/member-link')
jest.mock('@/lib/agent/router')
jest.mock('@/lib/slack/client')
jest.mock('@/lib/slack/token-crypto', () => ({ decryptBotToken: () => 'xoxb-test' }))
jest.mock('@/lib/agent/llm/conversation')
jest.mock('../queue')
jest.mock('@/lib/agent/jobs/job')
jest.mock('@/lib/agent/jobs/card', () => ({ deliverJobCard: jest.fn() }))
jest.mock('../reply')
jest.mock('../workdeck-executor', () => ({ runAndFinishTurn: jest.fn() }))
jest.mock('../gate', () => ({
  ...jest.requireActual('../gate'),
  loadMessengerAgents: jest.fn(),
  loadChannelDefaultAgentId: jest.fn(),
  findThreadAgent: jest.fn(),
}))
jest.mock('../context', () => ({
  ...jest.requireActual('../context'),
  fetchThreadHistory: jest.fn(),
}))

const agent = {
  id: 'ag1',
  name: '에밀리',
  callWord: '에밀리',
  executor: 'workdeck' as const,
  persona: null,
  model: null,
  iconUrl: null,
  restrictMembers: false,
  allowedUserIds: [],
  scopes: [],
}
const ev = (o: Partial<InboundEvent> = {}): InboundEvent => ({
  teamId: 'T1',
  kind: 'message',
  channel: 'C1',
  user: 'U1',
  text: '에밀리 안녕',
  ts: '5.5',
  ...o,
})
const dl = { endsAt: Date.now() + 280_000 }
const msgFrom = (i: number, user: string) => ({
  slackUserId: user,
  author: null,
  text: `m${i}`,
  ts: `${i}.0`,
  isBot: false,
  edited: false,
})

beforeEach(() => {
  jest.resetAllMocks()
  ;(getBotId as jest.Mock).mockResolvedValue(null)
  ;(resolveEventSpace as jest.Mock).mockResolvedValue({
    status: 'routed',
    installation: { spaceId: 'S1', botToken: 'x', botTokenIv: 'x', botUserId: 'UBOT', scope: '' },
  })
  ;(loadMessengerAgents as jest.Mock).mockResolvedValue([agent])
  ;(loadChannelDefaultAgentId as jest.Mock).mockResolvedValue(null)
  ;(resolveSlackMember as jest.Mock).mockResolvedValue({ userId: 'M1', role: 'MEMBER' })
  ;(fetchThreadHistory as jest.Mock).mockResolvedValue({ history: [], historySource: 'none' })
  ;(createTurn as jest.Mock).mockResolvedValue({ id: 'T-1', created: true })
  ;(jobsEnabledFor as jest.Mock).mockReturnValue(false)
  ;(createJobWithTurn as jest.Mock).mockResolvedValue({ id: 'T-9', jobId: 'J-1', created: true })
  ;(loadConversation as jest.Mock).mockResolvedValue([])
  ;(prisma.agentTurn.findMany as jest.Mock).mockResolvedValue([])
  delete process.env.AGENT_THREAD_COMPAT_OFF
  ;(routeAgentMessage as jest.Mock).mockResolvedValue({ text: '답' })
})

describe('handleInbound', () => {
  it('message 의 <@UBOT> → ignored', async () => {
    expect(await handleInbound(ev({ text: '<@UBOT> 에밀리' }), dl)).toBe('ignored')
    expect(createTurn).not.toHaveBeenCalled()
  })

  it('내장 봇: 연결 안 된 발신자 → routeAgentMessage 미호출, NOT_LINKED ephemeral', async () => {
    ;(resolveSlackMember as jest.Mock).mockResolvedValue(null)
    await handleInbound(ev({ kind: 'mention', text: '<@UBOT> 도움' }), dl)
    expect(routeAgentMessage).not.toHaveBeenCalled()
    expect(postGateNotice).toHaveBeenCalledWith(
      expect.objectContaining({ text: NOT_LINKED, user: 'U1' })
    )
  })

  it('내장 봇: 연결된 발신자 → routeAgentMessage + 스레드 답글', async () => {
    await handleInbound(ev({ kind: 'mention', text: '<@UBOT> 도움' }), dl)
    expect(routeAgentMessage).toHaveBeenCalledWith(
      expect.objectContaining({ spaceId: 'S1', text: '도움', threadTs: '5.5' })
    )
    expect(postMessage).toHaveBeenCalledWith(
      'xoxb-test',
      expect.objectContaining({ thread_ts: '5.5' })
    )
  })

  it('사용 권한이 없으면 NOT_ALLOWED (멘션)', async () => {
    ;(loadMessengerAgents as jest.Mock).mockResolvedValue([{ ...agent, restrictMembers: true }])
    await handleInbound(ev({ kind: 'mention', text: '<@UBOT> 에밀리' }), dl)
    expect(postGateNotice).toHaveBeenCalledWith(expect.objectContaining({ text: NOT_ALLOWED }))
    expect(createTurn).not.toHaveBeenCalled()
  })

  it('최상위 호출: conversations.history·저장 대화 호출 없음, untrusted=false, thread=ts', async () => {
    await handleInbound(ev(), dl)
    expect(loadConversation).not.toHaveBeenCalled()
    expect(createTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        untrustedContext: false,
        threadTs: '5.5',
        messageTs: '5.5',
        requesterUserId: 'M1',
      })
    )
    expect(drainThread).toHaveBeenCalled()
    expect(deliverReply).toHaveBeenCalledWith('T-1', dl)
  })

  it('Job 사용 Space → createJobWithTurn(createTurn 대신), 그 턴으로 이어서 처리', async () => {
    ;(jobsEnabledFor as jest.Mock).mockReturnValue(true)
    await handleInbound(ev(), dl)
    expect(jobsEnabledFor).toHaveBeenCalledWith('S1')
    expect(createTurn).not.toHaveBeenCalled()
    expect(createJobWithTurn).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: 'ag1', messageTs: '5.5', requesterUserId: 'M1' })
    )
    expect(deliverReply).toHaveBeenCalledWith('T-9', dl)
    expect(deliverJobCard).toHaveBeenCalledWith('J-1', dl) // 작업 카드 첫 게시
  })

  it('종료된 고아 Job 이라 턴이 없으면(id:null) 오류 없이 끝나고 실행·답글을 시도하지 않는다', async () => {
    ;(jobsEnabledFor as jest.Mock).mockReturnValue(true)
    ;(createJobWithTurn as jest.Mock).mockResolvedValue({ id: null, jobId: 'J-1', created: false })
    await expect(handleInbound(ev(), dl)).resolves.toBe('handled')
    expect(drainThread).not.toHaveBeenCalled()
    expect(deliverReply).not.toHaveBeenCalled()
  })

  it('강제 모드 예약 거부 → 요청자에게만 ephemeral 안내, Job·턴 없이 끝난다(실행·카드 없음)', async () => {
    ;(jobsEnabledFor as jest.Mock).mockReturnValue(true)
    ;(createJobWithTurn as jest.Mock).mockRejectedValue(new AgentCreditExceededError('quota'))
    await expect(handleInbound(ev(), dl)).resolves.toBe('handled')
    expect(postGateNotice).toHaveBeenCalledWith(expect.objectContaining({ text: CREDIT_EXHAUSTED }))
    expect(CREDIT_EXHAUSTED).toContain('크레딧')
    expect(drainThread).not.toHaveBeenCalled()
    expect(deliverJobCard).not.toHaveBeenCalled()
  })

  it.each(['price', 'config'] as const)(
    "예약 거부 사유 '%s' 는 소진이 아니라 설정 안내를 보낸다",
    async (reason) => {
      ;(jobsEnabledFor as jest.Mock).mockReturnValue(true)
      ;(createJobWithTurn as jest.Mock).mockRejectedValue(new AgentCreditExceededError(reason))
      await expect(handleInbound(ev(), dl)).resolves.toBe('handled')
      expect(postGateNotice).toHaveBeenCalledWith(
        expect.objectContaining({ text: CREDIT_NOT_CONFIGURED })
      )
      expect(postGateNotice).not.toHaveBeenCalledWith(
        expect.objectContaining({ text: CREDIT_EXHAUSTED })
      )
    }
  )

  it('예약 거부가 아닌 생성 오류는 그대로 올린다', async () => {
    ;(jobsEnabledFor as jest.Mock).mockReturnValue(true)
    ;(createJobWithTurn as jest.Mock).mockRejectedValue(new Error('db'))
    await expect(handleInbound(ev(), dl)).rejects.toThrow('db')
  })

  it('Job 목록 밖 Space → createTurn, Job 없음', async () => {
    await handleInbound(ev(), dl)
    expect(createJobWithTurn).not.toHaveBeenCalled()
    expect(createTurn).toHaveBeenCalled()
    expect(deliverJobCard).not.toHaveBeenCalled() // Job 이 없으면 카드도 없다
  })

  it('내장 봇은 Job 을 만들지 않는다', async () => {
    ;(jobsEnabledFor as jest.Mock).mockReturnValue(true)
    await handleInbound(ev({ kind: 'mention', text: '<@UBOT> 도움' }), dl)
    expect(createJobWithTurn).not.toHaveBeenCalled()
    expect(createTurn).not.toHaveBeenCalled()
  })

  it('다른 사람 메시지 있는 스레드 → createTurn untrustedContext=true', async () => {
    ;(fetchThreadHistory as jest.Mock).mockResolvedValue({
      history: [msgFrom(1, 'U2')],
      historySource: 'thread',
    })
    await handleInbound(ev({ threadTs: '1.0' }), dl)
    expect(createTurn).toHaveBeenCalledWith(expect.objectContaining({ untrustedContext: true }))
  })

  it('마지막 30개 밖의 타인·발신자 불명 메시지도 untrustedContext=true 로 보존', async () => {
    const history = [
      msgFrom(1, 'U2'),
      ...Array.from({ length: 39 }, (_, i) => msgFrom(i + 2, 'U1')),
    ]
    ;(fetchThreadHistory as jest.Mock).mockResolvedValue({ history, historySource: 'thread' })
    await handleInbound(ev({ threadTs: '1.0' }), dl)
    const arg = (createTurn as jest.Mock).mock.calls[0][0]
    expect(arg.untrustedContext).toBe(true)
    expect(arg.input.history).toHaveLength(30)
    expect(arg.input.history[0].text).toBe('m11')
  })

  it('스레드 이력 unavailable + 저장 대화 → historySource=stored, untrusted', async () => {
    ;(fetchThreadHistory as jest.Mock).mockResolvedValue({
      history: [],
      historySource: 'unavailable',
    })
    ;(loadConversation as jest.Mock).mockResolvedValue([{ role: 'user', content: '앞선 말' }])
    await handleInbound(ev({ threadTs: '1.0' }), dl)
    expect(loadConversation).toHaveBeenCalledWith('S1', 'C1', '1.0', 'ag1')
    const arg = (createTurn as jest.Mock).mock.calls[0][0]
    expect(arg.input.historySource).toBe('stored')
    expect(arg.input.history).toHaveLength(1)
    expect(arg.untrustedContext).toBe(true)
  })

  it('hermes 에이전트는 큐에만 넣고 직접 돌리지 않는다', async () => {
    ;(loadMessengerAgents as jest.Mock).mockResolvedValue([{ ...agent, executor: 'hermes' }])
    await handleInbound(ev(), dl)
    expect(createTurn).toHaveBeenCalled()
    expect(drainThread).not.toHaveBeenCalled()
  })

  it('M5: 호출어만 부른 message — 미연결/권한 없음은 안내 없이 ignored', async () => {
    ;(resolveSlackMember as jest.Mock).mockResolvedValueOnce(null)
    expect(await handleInbound(ev(), dl)).toBe('ignored')
    ;(loadMessengerAgents as jest.Mock).mockResolvedValue([{ ...agent, restrictMembers: true }])
    expect(await handleInbound(ev(), dl)).toBe('ignored')
    expect(postGateNotice).not.toHaveBeenCalled()
    expect(createTurn).not.toHaveBeenCalled()
  })

  it('M4: 안내·내장 봇 답글·미등록 채널 힌트 게시 에러는 삼킨다(수신함 재시도 중복 방지)', async () => {
    const err = jest.spyOn(console, 'error').mockImplementation(() => {})
    ;(postGateNotice as jest.Mock).mockRejectedValue(new Error('slack 5xx'))
    ;(resolveSlackMember as jest.Mock).mockResolvedValueOnce(null)
    await expect(handleInbound(ev({ kind: 'mention', text: '<@UBOT> x' }), dl)).resolves.toBe(
      'handled'
    )
    ;(loadMessengerAgents as jest.Mock).mockResolvedValue([{ ...agent, restrictMembers: true }])
    await expect(handleInbound(ev({ kind: 'mention', text: '<@UBOT> 에밀리' }), dl)).resolves.toBe(
      'handled'
    )
    ;(postMessage as jest.Mock).mockRejectedValue(new Error('timeout'))
    ;(loadMessengerAgents as jest.Mock).mockResolvedValue([agent])
    await expect(handleInbound(ev({ kind: 'mention', text: '<@UBOT> 도움' }), dl)).resolves.toBe(
      'handled'
    )
    ;(resolveEventSpace as jest.Mock).mockResolvedValue({
      status: 'unmapped',
      botToken: 'x',
      botTokenIv: 'x',
    })
    await expect(handleInbound(ev({ kind: 'mention', text: '<@UBOT> x' }), dl)).resolves.toBe(
      'handled'
    )
    err.mockRestore()
  })
})

describe('Slack 이스케이프', () => {
  it('input.text 와 내장 봇 text 는 &amp;·&lt;·&gt; 를 풀고, 호출어 매칭은 원문 그대로', async () => {
    await handleInbound(ev({ text: '에밀리 a &amp;&amp; b &lt;x&gt;' }), dl)
    expect(createTurn).toHaveBeenCalledWith(
      expect.objectContaining({ input: expect.objectContaining({ text: '에밀리 a && b <x>' }) })
    )
    await handleInbound(ev({ kind: 'mention', text: '<@UBOT> &lt;b&gt;' }), dl)
    expect(routeAgentMessage).toHaveBeenCalledWith(expect.objectContaining({ text: '<b>' }))
  })
})

describe('스레드 호환(Job 허용 Space)', () => {
  const reply = (o: Partial<InboundEvent> = {}) =>
    ev({ text: '그럼 다음은?', threadTs: '1.0', ts: '3.0', ...o })
  const turnRow = (replyTs: string) => ({ replyTs })
  beforeEach(() => {
    ;(jobsEnabledFor as jest.Mock).mockReturnValue(true)
    ;(fetchThreadHistory as jest.Mock).mockResolvedValue({
      history: [msgFrom(1, 'U1')],
      historySource: 'thread',
    })
  })

  it('호출어 없는 답글 → 스레드 에이전트로 이어 간다(Job 으로 생성)', async () => {
    ;(findThreadAgent as jest.Mock).mockResolvedValue(agent)
    expect(await handleInbound(reply(), dl)).toBe('handled')
    expect(findThreadAgent).toHaveBeenCalledWith(
      expect.objectContaining({ spaceId: 'S1', threadTs: '1.0', user: 'U1' })
    )
    expect(createJobWithTurn).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'ag1' }))
  })
  // reply() 의 ts 는 '3.0' — 이력은 그보다 앞의 글만 실제와 같다.
  const m = (ts: string, user: string, isBot = false) => ({ ...msgFrom(0, user), ts, isBot })
  it('에이전트 답 뒤에 다른 사람 글이 있으면 호출어 없는 답글은 무시, 호출어가 있으면 처리', async () => {
    ;(findThreadAgent as jest.Mock).mockResolvedValue(agent)
    ;(prisma.agentTurn.findMany as jest.Mock).mockResolvedValue([{ replyTs: '1.5' }])
    ;(fetchThreadHistory as jest.Mock).mockResolvedValue({
      history: [m('1.0', 'U1'), m('1.5', 'UBOT', true), m('2.0', 'U2')],
      historySource: 'thread',
    })
    expect(await handleInbound(reply(), dl)).toBe('ignored')
    expect(createJobWithTurn).not.toHaveBeenCalled()
    expect(await handleInbound(reply({ text: '에밀리 요약해줘' }), dl)).toBe('handled')
    expect(createJobWithTurn).toHaveBeenCalledTimes(1)
  })
  it('다른 사람 글 뒤에 에이전트가 다시 답했으면 호출어 없이 이어 간다', async () => {
    ;(findThreadAgent as jest.Mock).mockResolvedValue(agent)
    ;(prisma.agentTurn.findMany as jest.Mock).mockResolvedValue([{ replyTs: '2.5' }])
    ;(fetchThreadHistory as jest.Mock).mockResolvedValue({
      history: [m('1.0', 'U1'), m('2.0', 'U2'), m('2.5', 'UBOT', true), m('2.7', 'U1')],
      historySource: 'thread',
    })
    expect(await handleInbound(reply(), dl)).toBe('handled')
  })
  it('다른 앱 봇 글은 에이전트 답으로 치지 않는다', async () => {
    ;(findThreadAgent as jest.Mock).mockResolvedValue(agent)
    ;(prisma.agentTurn.findMany as jest.Mock).mockResolvedValue([{ replyTs: '1.5' }])
    ;(fetchThreadHistory as jest.Mock).mockResolvedValue({
      history: [m('1.0', 'U1'), m('1.5', 'UBOT', true), m('2.0', 'U2'), m('2.5', 'UOTHER', true)],
      historySource: 'thread',
    })
    expect(await handleInbound(reply(), dl)).toBe('ignored')
  })
  it('지금 글보다 뒤에 올라온 글은 보지 않는다', async () => {
    ;(findThreadAgent as jest.Mock).mockResolvedValue(agent)
    ;(prisma.agentTurn.findMany as jest.Mock).mockResolvedValue([{ replyTs: '1.5' }])
    ;(fetchThreadHistory as jest.Mock).mockResolvedValue({
      history: [m('1.0', 'U1'), m('1.5', 'UBOT', true), m('4.0', 'U2')],
      historySource: 'thread',
    })
    expect(await handleInbound(reply(), dl)).toBe('handled')
  })
  it('이어 쓴 답글인데 스레드 이력을 못 읽으면 무시', async () => {
    ;(findThreadAgent as jest.Mock).mockResolvedValue(agent)
    ;(fetchThreadHistory as jest.Mock).mockResolvedValue({
      history: [],
      historySource: 'unavailable',
    })
    expect(await handleInbound(reply(), dl)).toBe('ignored')
  })
  it('스레드 에이전트가 없거나(비활성·턴 없음) 멘션이 아닌 최상위면 무시', async () => {
    ;(findThreadAgent as jest.Mock).mockResolvedValue(null)
    expect(await handleInbound(reply(), dl)).toBe('ignored')
    expect(await handleInbound(ev({ text: '그냥' }), dl)).toBe('ignored')
    expect(createJobWithTurn).not.toHaveBeenCalled()
  })
  it('다른 에이전트 호출어가 있으면 그 에이전트(스레드 조회 없음)', async () => {
    await handleInbound(reply({ text: '에밀리 이건?' }), dl)
    expect(findThreadAgent).not.toHaveBeenCalled()
  })
  it('권한 없는 에이전트로 이어 가면 안내 없이 ignored', async () => {
    ;(findThreadAgent as jest.Mock).mockResolvedValue({ ...agent, restrictMembers: true })
    expect(await handleInbound(reply(), dl)).toBe('ignored')
    expect(postGateNotice).not.toHaveBeenCalled()
  })
  it('봇 멘션이 든 스레드 답글은 app_mention 이 따로 오므로 무시(중복 실행 방지)', async () => {
    ;(findThreadAgent as jest.Mock).mockResolvedValue(agent)
    expect(await handleInbound(reply({ text: '<@UBOT> 그럼 다음은?' }), dl)).toBe('ignored')
    expect(createJobWithTurn).not.toHaveBeenCalled()
  })
  it('스위치가 꺼지면 카드도 이력에 남긴다(fetchThreadHistory dropCards=false)', async () => {
    process.env.AGENT_THREAD_COMPAT_OFF = '1'
    await handleInbound(reply({ text: '에밀리 이건?' }), dl)
    expect((fetchThreadHistory as jest.Mock).mock.calls[0][3]).toBe(false)
  })
  it('Job 없는 Space 면 이어 말하기를 끈다', async () => {
    ;(jobsEnabledFor as jest.Mock).mockReturnValue(false)
    ;(findThreadAgent as jest.Mock).mockResolvedValue(agent)
    expect(await handleInbound(reply(), dl)).toBe('ignored')
    expect(findThreadAgent).not.toHaveBeenCalled()
  })
  it('AGENT_THREAD_COMPAT_OFF=1 이면 이어 말하기를 끈다', async () => {
    process.env.AGENT_THREAD_COMPAT_OFF = '1'
    ;(findThreadAgent as jest.Mock).mockResolvedValue(agent)
    expect(await handleInbound(reply(), dl)).toBe('ignored')
  })

  describe('자기 trusted 답글 신뢰', () => {
    const botReply = (ts: string, o = {}) => ({
      ...msgFrom(2, 'UBOT'),
      ts,
      isBot: true,
      ...o,
    })
    const run = async (history: unknown[], rows: { replyTs: string }[] = [turnRow('2.0')]) => {
      ;(fetchThreadHistory as jest.Mock).mockResolvedValue({ history, historySource: 'thread' })
      ;(prisma.agentTurn.findMany as jest.Mock).mockResolvedValue(rows)
      await handleInbound(ev({ threadTs: '1.0', ts: '3.0' }), dl)
      return (createJobWithTurn as jest.Mock).mock.calls[0][0].untrustedContext
    }
    it('요청자 글 + 같은 에이전트 trusted 답글 → trusted, 조회 조건에 agentId·POSTED·untrusted=false', async () => {
      expect(await run([msgFrom(1, 'U1'), botReply('2.0')])).toBe(false)
      expect(prisma.agentTurn.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            spaceId: 'S1',
            channelId: 'C1',
            threadTs: '1.0',
            agentId: 'ag1',
            requesterSlackUserId: expect.any(String),
            untrustedContext: false,
            replyStatus: 'POSTED',
          }),
        })
      )
    })
    it('집합에 없는 봇 글·편집된 답글·다른 봇 → untrusted', async () => {
      expect(await run([msgFrom(1, 'U1'), botReply('9.0')])).toBe(true)
    })
    it('편집된 답글 → untrusted', async () => {
      expect(await run([botReply('2.0', { edited: true })])).toBe(true)
    })
    it('다른 봇(user 다름) → untrusted', async () => {
      expect(await run([botReply('2.0', { slackUserId: 'UX' })])).toBe(true)
    })
    it('username 답글(user 없음, bot_id 일치) → trusted, auth.test 는 필요할 때만', async () => {
      ;(getBotId as jest.Mock).mockResolvedValue('B1')
      const named = botReply('2.0', { slackUserId: null, botId: 'B1' })
      expect(await run([msgFrom(1, 'U1'), named])).toBe(false)
      expect(getBotId).toHaveBeenCalledWith('xoxb-test', 'UBOT')
    })
    it('username 답글인데 bot_id 조회 실패(null) → untrusted', async () => {
      const named = botReply('2.0', { slackUserId: null, botId: 'B1' })
      expect(await run([msgFrom(1, 'U1'), named])).toBe(true)
    })
    it('우리 trusted 답글이 이력에 없으면 getBotId 를 부르지 않는다', async () => {
      expect(await run([msgFrom(1, 'U1')])).toBe(false)
      expect(getBotId).not.toHaveBeenCalled()
    })
    it('스위치가 켜지면(OFF=1) 지금 규칙: 봇 글은 untrusted, 조회도 안 한다', async () => {
      process.env.AGENT_THREAD_COMPAT_OFF = '1'
      expect(await run([botReply('2.0')])).toBe(true)
      expect(prisma.agentTurn.findMany).not.toHaveBeenCalled()
    })
  })
})
