/** @jest-environment node */
import { runAndFinishTurn, runWorkdeckTurn } from '../workdeck-executor'
import type { StartedTurn } from '../queue'
import { finishTurn } from '../queue'
import { deliverReply } from '../reply'
import { deliverJobCard } from '@/lib/agent/jobs/card'
import { loadMessengerAgents } from '../gate'
import { runAgentLoop } from '@/lib/agent/llm/agent-loop'
import { appendConversation, loadConversation } from '@/lib/agent/llm/conversation'
import { checkAndIncrementUsage, recordResponseUsage } from '@/lib/agent/llm/usage'
import { prisma } from '@/lib/prisma'
import { downloadSlackImage } from '../context'
import { beginCall, commitResponse, endCall, settleJob } from '@/lib/agent/billing/credit-ledger'
const mockWithdrawn = { user: false, owner: false }
jest.mock('@/lib/account/withdrawn', () => ({
  isUserWithdrawn: async () => mockWithdrawn.user,
  isSpaceOwnerWithdrawing: async () => mockWithdrawn.owner,
}))


jest.mock('@/lib/prisma', () => ({
  prisma: {
    slackInstallation: { findUnique: jest.fn() },
    spaceMember: { findUnique: jest.fn() },
    agentTurn: { findUnique: jest.fn() },
  },
}))
jest.mock('@/lib/slack/token-crypto', () => ({ decryptBotToken: () => 'xoxb-test' }))
jest.mock('@/lib/agent/llm/agent-loop')
jest.mock('@/lib/agent/llm/conversation', () => ({
  loadConversation: jest.fn().mockResolvedValue([]),
  appendConversation: jest.fn(),
}))
jest.mock('@/lib/agent/llm/usage')
jest.mock('@/lib/agent/billing/credit-ledger', () => ({
  beginCall: jest.fn(),
  commitResponse: jest.fn(),
  endCall: jest.fn(),
  settleJob: jest.fn(),
}))
jest.mock('../queue', () => ({
  EXECUTOR_TIMEOUT_MS: { workdeck: 120_000 },
  TURN_TIMEOUT_NOTICE: '시간 초과 안내',
  finishTurn: jest.fn(),
}))
jest.mock('../reply', () => ({ deliverReply: jest.fn() }))
jest.mock('@/lib/agent/jobs/card', () => ({ deliverJobCard: jest.fn() }))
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
  jobId: null,
})
const dl = { endsAt: Date.now() + 280_000 }
const loop = runAgentLoop as jest.Mock

beforeEach(() => {
  jest.clearAllMocks()
  ;(checkAndIncrementUsage as jest.Mock).mockResolvedValue({ allowed: true })
  ;(prisma.spaceMember.findUnique as jest.Mock).mockResolvedValue({ id: 'sm1' })
  ;(prisma.agentTurn.findUnique as jest.Mock).mockResolvedValue({ status: 'RUNNING' })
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
    expect(a.onUsage).toEqual(expect.any(Function))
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

  it('응답 2개 뒤 루프 예외 → 응답마다 기록 2회(턴 id 기반 키), 결과는 실패', async () => {
    loop.mockImplementation(async (a) => {
      await a.onUsage({ index: 0, inputTokens: 5, outputTokens: 1, model: 'm' })
      await a.onUsage({ index: 1, inputTokens: 6, outputTokens: 2, model: 'm' })
      throw new Error('boom')
    })
    const r = await runWorkdeckTurn(turn(false), agent, 'xoxb')
    expect(r.ok).toBe(false)
    expect(recordResponseUsage).toHaveBeenCalledTimes(2)
    expect(recordResponseUsage).toHaveBeenNthCalledWith(
      2,
      undefined,
      expect.objectContaining({
        spaceId: 'S1',
        idempotencyKey: 'turn:T1:resp:1',
        inputTokens: 6,
        outputTokens: 2,
        workId: 'wk_1',
      })
    )
  })

  it('턴이 RUNNING 이 아니면 onUsage 가 stop 을 돌려준다(기록은 남긴다)', async () => {
    const verdicts: string[] = []
    loop.mockImplementation(async (a) => {
      verdicts.push(await a.onUsage({ index: 0, inputTokens: 1, outputTokens: 1, model: 'm' }))
      ;(prisma.agentTurn.findUnique as jest.Mock).mockResolvedValue({ status: 'FAILED' })
      verdicts.push(await a.onUsage({ index: 1, inputTokens: 1, outputTokens: 1, model: 'm' }))
      return { text: 'x', usage: { inputTokens: 2, outputTokens: 2 }, model: 'm' }
    })
    await runWorkdeckTurn(turn(false), agent, 'xoxb')
    expect(verdicts).toEqual(['continue', 'stop'])
    expect(recordResponseUsage).toHaveBeenCalledTimes(2)
  })

  it('기록이 한 번 실패하면 재시도해 성공하고 루프는 계속된다', async () => {
    ;(recordResponseUsage as jest.Mock).mockRejectedValueOnce(new Error('db'))
    loop.mockImplementation(async (a) => {
      expect(await a.onUsage({ index: 0, inputTokens: 1, outputTokens: 1, model: 'm' })).toBe(
        'continue'
      )
      return { text: '답변', usage: { inputTokens: 1, outputTokens: 1 }, model: 'm' }
    })
    expect(await runWorkdeckTurn(turn(false), agent, 'xoxb')).toEqual({ ok: true, text: '답변' })
    expect(recordResponseUsage).toHaveBeenCalledTimes(2)
  })

  it('재시도까지 실패하면 onUsage 가 던진다(루프가 전파해 턴이 실패한다)', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    ;(recordResponseUsage as jest.Mock)
      .mockRejectedValueOnce(new Error('db'))
      .mockRejectedValueOnce(new Error('db'))
    loop.mockImplementation(async (a) => {
      await a.onUsage({ index: 0, inputTokens: 1, outputTokens: 1, model: 'm' })
      return { text: '답변', usage: { inputTokens: 1, outputTokens: 1 }, model: 'm' }
    })
    expect((await runWorkdeckTurn(turn(false), agent, 'xoxb')).ok).toBe(false)
    expect(recordResponseUsage).toHaveBeenCalledTimes(2)
    spy.mockRestore()
  })

  it('턴 상태 조회가 실패하면 onUsage 가 stop 을 돌려준다', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    ;(prisma.agentTurn.findUnique as jest.Mock).mockRejectedValue(new Error('db'))
    const verdicts: string[] = []
    loop.mockImplementation(async (a) => {
      verdicts.push(await a.onUsage({ index: 0, inputTokens: 1, outputTokens: 1, model: 'm' }))
      return { text: '답변', usage: { inputTokens: 1, outputTokens: 1 }, model: 'm' }
    })
    await runWorkdeckTurn(turn(false), agent, 'xoxb')
    expect(verdicts).toEqual(['stop'])
    spy.mockRestore()
  })
})

describe('runWorkdeckTurn — Job 턴(크레딧 원장)', () => {
  const jobTurn = () => ({ ...turn(false), jobId: 'J1' })
  beforeEach(() => {
    ;(beginCall as jest.Mock).mockResolvedValue('continue')
  })

  it('onUsage 는 commitResponse 를 쓰고 recordResponseUsage·recordTokens 경로는 쓰지 않는다', async () => {
    loop.mockImplementation(async (a) => {
      expect(await a.onUsage({ index: 0, inputTokens: 5, outputTokens: 1, model: 'm' })).toBe(
        'continue'
      )
      return { text: '답변', usage: { inputTokens: 5, outputTokens: 1 }, model: 'm' }
    })
    await runWorkdeckTurn(jobTurn(), agent, 'xoxb')
    expect(commitResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 'J1',
        turnId: 'T1',
        index: 0,
        spaceId: 'S1',
        idempotencyKey: 'turn:T1:resp:0',
        workId: 'wk_1',
        inputTokens: 5,
      })
    )
    expect(recordResponseUsage).not.toHaveBeenCalled()
  })

  it('커밋이 FAILED 턴이면 stop, 커밋 실패는 한 번 재시도한 뒤 던진다', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    ;(prisma.agentTurn.findUnique as jest.Mock).mockResolvedValue({ status: 'FAILED' })
    loop.mockImplementation(async (a) => {
      expect(await a.onUsage({ index: 0, inputTokens: 1, outputTokens: 1, model: 'm' })).toBe(
        'stop'
      )
      ;(commitResponse as jest.Mock)
        .mockRejectedValueOnce(new Error('db'))
        .mockRejectedValueOnce(new Error('db'))
      await a.onUsage({ index: 1, inputTokens: 1, outputTokens: 1, model: 'm' })
      return { text: 'x', usage: { inputTokens: 1, outputTokens: 1 }, model: 'm' }
    })
    expect((await runWorkdeckTurn(jobTurn(), agent, 'xoxb')).ok).toBe(false)
    expect(commitResponse).toHaveBeenCalledTimes(3)
    spy.mockRestore()
  })

  it('beforeCall = beginCall(마감까지 남은 시간) 하나로 예약·상태 기록을 맡기고, stop 이면 stop', async () => {
    let hooks: {
      beforeCall: (i: number) => Promise<string>
      afterCallError: (i: number) => Promise<void>
    }
    loop.mockImplementation(async (a) => {
      hooks = a
      return { text: 'x', usage: { inputTokens: 1, outputTokens: 1 }, model: 'm' }
    })
    await runWorkdeckTurn(jobTurn(), agent, 'xoxb')
    expect(await hooks!.beforeCall(2)).toBe('continue')
    expect(beginCall).toHaveBeenCalledWith('J1', 'T1', 2, expect.any(Number))
    ;(beginCall as jest.Mock).mockResolvedValueOnce('stop')
    expect(await hooks!.beforeCall(4)).toBe('stop')
    await hooks!.afterCallError(5)
    expect(endCall).toHaveBeenCalledWith('J1', 5)
  })

  it('afterCallError: endCall 이 실패하면 한 번 더 시도하고, 계속 실패하면 jobId·index 를 로그한다', async () => {
    let hooks: { afterCallError: (i: number) => Promise<void> }
    loop.mockImplementation(async (a) => {
      hooks = a
      return { text: 'x', usage: { inputTokens: 1, outputTokens: 1 }, model: 'm' }
    })
    await runWorkdeckTurn(jobTurn(), agent, 'xoxb')
    const err = jest.spyOn(console, 'error').mockImplementation(() => {})
    ;(endCall as jest.Mock).mockClear()
    ;(endCall as jest.Mock).mockRejectedValueOnce(new Error('db')).mockResolvedValueOnce(undefined)
    await hooks!.afterCallError(7)
    expect(endCall).toHaveBeenCalledTimes(2)
    expect(err).not.toHaveBeenCalled()
    ;(endCall as jest.Mock).mockClear()
    ;(endCall as jest.Mock).mockRejectedValue(new Error('db'))
    await hooks!.afterCallError(8)
    expect(endCall).toHaveBeenCalledTimes(2)
    expect(err).toHaveBeenCalledWith(expect.stringContaining('jobId=J1 index=8'), expect.any(Error))
    ;(endCall as jest.Mock).mockReset()
    err.mockRestore()
  })

  it('Job 이 없는 턴은 훅 없이 recordResponseUsage 만 쓴다', async () => {
    loop.mockImplementation(async (a) => {
      expect(a.beforeCall).toBeUndefined()
      expect(a.afterCallError).toBeUndefined()
      await a.onUsage({ index: 0, inputTokens: 1, outputTokens: 1, model: 'm' })
      return { text: '답변', usage: { inputTokens: 1, outputTokens: 1 }, model: 'm' }
    })
    await runWorkdeckTurn(turn(false), agent, 'xoxb')
    expect(recordResponseUsage).toHaveBeenCalledTimes(1)
    expect(commitResponse).not.toHaveBeenCalled()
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
    expect(finishTurn).toHaveBeenCalledWith(
      'T1',
      { ok: true, text: '답변' },
      '답변',
      expect.any(Function)
    )
    expect(deliverReply).toHaveBeenCalledWith('T1', dl)
  })

  it('Job 턴이면 답글 게시 뒤 카드를 갱신하고, Job 이 없으면 카드를 건드리지 않는다', async () => {
    ;(loadMessengerAgents as jest.Mock).mockResolvedValue([agent])
    ;(prisma.slackInstallation.findUnique as jest.Mock).mockResolvedValue({
      botToken: 'x',
      botTokenIv: 'x',
    })
    await runAndFinishTurn({ ...turn(false), jobId: 'J1' }, dl)
    expect(deliverJobCard).toHaveBeenCalledWith('J1', dl)
    ;(deliverJobCard as jest.Mock).mockClear()
    await runAndFinishTurn(turn(false), dl)
    expect(deliverJobCard).not.toHaveBeenCalled()
  })

  it('Job 턴은 끝난 뒤 settleJob 을 부르고(실패해도 답글·카드는 계속), Job 이 없으면 부르지 않는다', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    ;(loadMessengerAgents as jest.Mock).mockResolvedValue([agent])
    ;(prisma.slackInstallation.findUnique as jest.Mock).mockResolvedValue({
      botToken: 'x',
      botTokenIv: 'x',
    })
    ;(settleJob as jest.Mock).mockRejectedValueOnce(new Error('db'))
    await runAndFinishTurn({ ...turn(false), jobId: 'J1' }, dl)
    expect(settleJob).toHaveBeenCalledWith('J1')
    expect(deliverJobCard).toHaveBeenCalledWith('J1', dl)
    ;(settleJob as jest.Mock).mockClear()
    await runAndFinishTurn(turn(false), dl)
    expect(settleJob).not.toHaveBeenCalled()
    spy.mockRestore()
  })

  it('대화 기록은 finishTurn 의 전이 트랜잭션 안(onFinished(tx))에서 같은 tx 로 쓴다', async () => {
    ;(loadMessengerAgents as jest.Mock).mockResolvedValue([agent])
    ;(prisma.slackInstallation.findUnique as jest.Mock).mockResolvedValue({
      botToken: 'x',
      botTokenIv: 'x',
    })
    const tx = { marker: 'tx' }
    ;(finishTurn as jest.Mock).mockImplementationOnce(async (_i, _r, _t, onFinished) => {
      expect(appendConversation).not.toHaveBeenCalled() // 전이 전에는 쓰지 않는다
      await onFinished(tx)
      return true
    })
    await runAndFinishTurn(turn(false), dl)
    expect(appendConversation).toHaveBeenCalledWith(
      expect.objectContaining({ agentKey: 'ag1' }),
      tx
    )
  })

  const setup = () => {
    ;(loadMessengerAgents as jest.Mock).mockResolvedValue([agent])
    ;(prisma.slackInstallation.findUnique as jest.Mock).mockResolvedValue({
      botToken: 'x',
      botTokenIv: 'x',
    })
    return jest.spyOn(console, 'error').mockImplementation(() => {})
  }
  // finishTurn 이 onFinished(tx) 를 부르고 그 오류를 그대로 올리는 척한다.
  const failingAppend = () =>
    (finishTurn as jest.Mock).mockImplementationOnce(async (_i, _r, _t, onFinished) => {
      await onFinished({})
      return true
    })

  it('대화 기록이 한 번 실패하면 한 번 더 시도하고, 성공하면 DONE 으로 끝낸다', async () => {
    const errSpy = setup()
    ;(appendConversation as jest.Mock).mockRejectedValueOnce(new Error('boom'))
    failingAppend()
    ;(finishTurn as jest.Mock).mockImplementationOnce(async (_i, _r, _t, onFinished) => {
      await onFinished({})
      return true
    })
    await runAndFinishTurn(turn(false), dl)
    expect((finishTurn as jest.Mock).mock.calls).toHaveLength(2)
    expect((finishTurn as jest.Mock).mock.calls[1][1].ok).toBe(true)
    expect((finishTurn as jest.Mock).mock.calls[1][3]).toBeDefined()
    expect(deliverReply).toHaveBeenCalledWith('T1', dl)
    errSpy.mockRestore()
  })

  it('대화 기록이 두 번 실패해도 기록 없이 DONE 으로 끝내 답을 전달하고, turnId 와 오류를 남긴다', async () => {
    const errSpy = setup()
    ;(appendConversation as jest.Mock).mockRejectedValue(new Error('boom'))
    failingAppend()
    failingAppend()
    ;(finishTurn as jest.Mock).mockResolvedValueOnce(true)
    await runAndFinishTurn(turn(false), dl)
    const calls = (finishTurn as jest.Mock).mock.calls
    expect(calls).toHaveLength(3)
    expect(calls[2][1].ok).toBe(true)
    expect(calls[2][3]).toBeUndefined() // 기록 없이
    expect(calls.every((c) => c[1].error !== 'conversation append failed')).toBe(true)
    expect(deliverReply).toHaveBeenCalledWith('T1', dl)
    expect(errSpy.mock.calls.some((c) => String(c[0]).includes('turnId=T1'))).toBe(true)
    ;(appendConversation as jest.Mock).mockReset()
    errSpy.mockRestore()
  })

  it('기록과 무관한 finishTurn 오류는 기록 실패로 오인하지 않고 그대로 올린다', async () => {
    const errSpy = setup()
    ;(finishTurn as jest.Mock).mockRejectedValueOnce(
      Object.assign(new Error('tx closed'), { code: 'P2028' })
    )
    await expect(runAndFinishTurn(turn(false), dl)).rejects.toThrow('tx closed')
    expect((finishTurn as jest.Mock).mock.calls).toHaveLength(1)
    expect(deliverReply).not.toHaveBeenCalled()
    errSpy.mockRestore()
  })

  it('ok:false 결과는 onFinished 없이 닫는다(대화 미기록)', async () => {
    ;(loadMessengerAgents as jest.Mock).mockResolvedValue([])
    await runAndFinishTurn(turn(false), dl)
    expect((finishTurn as jest.Mock).mock.calls[0][3]).toBeUndefined()
  })

  it('루프 중 취소돼 finishTurn 이 false 면 대화를 기록하지 않는다', async () => {
    ;(loadMessengerAgents as jest.Mock).mockResolvedValue([agent])
    ;(prisma.slackInstallation.findUnique as jest.Mock).mockResolvedValue({
      botToken: 'x',
      botTokenIv: 'x',
    })
    ;(finishTurn as jest.Mock).mockResolvedValue(false)
    await runAndFinishTurn(turn(false), dl)
    expect(loop).toHaveBeenCalled()
    expect(appendConversation).not.toHaveBeenCalled()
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
