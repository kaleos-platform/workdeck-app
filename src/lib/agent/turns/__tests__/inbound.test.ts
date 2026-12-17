/** @jest-environment node */
import { handleInbound, NOT_LINKED, type InboundEvent } from '../inbound'
import { CREDIT_EXHAUSTED, CREDIT_NOT_CONFIGURED, NOT_ALLOWED } from '../types'
import { AgentCreditExceededError } from '@/lib/agent/billing/credit-ledger'
import { resolveEventSpace } from '@/lib/slack/tenant'
import { resolveSlackMember } from '@/lib/slack/member-link'
import { routeAgentMessage } from '@/lib/agent/router'
import { postMessage } from '@/lib/slack/client'
import { loadChannelDefaultAgentId, loadMessengerAgents } from '../gate'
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
})

beforeEach(() => {
  jest.resetAllMocks()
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
