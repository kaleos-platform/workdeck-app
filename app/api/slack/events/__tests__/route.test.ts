/** @jest-environment node */
import type { NextRequest } from 'next/server'
import { POST } from '../route'
import { hasAgentThread, hasCallWordCandidate } from '@/lib/agent/turns/gate'
import { processInbox, recordInboxEvent } from '@/lib/agent/turns/inbox'

const afterMock = jest.fn()
jest.mock('next/server', () => ({
  after: (fn: () => unknown) => afterMock(fn),
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}))
jest.mock('@/lib/slack/verify', () => ({ verifySlackSignature: () => true }))
jest.mock('@/lib/agent/turns/gate', () => ({
  hasCallWordCandidate: jest.fn(),
  hasAgentThread: jest.fn(),
  threadCompatOn: () => process.env.AGENT_THREAD_COMPAT_OFF !== '1',
}))
jest.mock('@/lib/agent/turns/inbox', () => ({
  recordInboxEvent: jest.fn(),
  processInbox: jest.fn().mockResolvedValue(undefined),
}))

const record = recordInboxEvent as jest.Mock
const candidate = hasCallWordCandidate as jest.Mock
const agentThread = hasAgentThread as jest.Mock

function req(event: Record<string, unknown>, headers: Record<string, string> = {}) {
  const body = JSON.stringify({ type: 'event_callback', team_id: 'T1', event_id: 'Ev1', event })
  return {
    text: async () => body,
    headers: { get: (k: string) => headers[k] ?? null },
  } as unknown as NextRequest
}
const msg = { type: 'message', user: 'U1', channel: 'C1', ts: '1.1', text: '에밀리 안녕' }

describe('POST /api/slack/events', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    candidate.mockResolvedValue(true)
    agentThread.mockResolvedValue(false)
    delete process.env.AGENT_THREAD_COMPAT_OFF
    record.mockResolvedValue({ id: 'in1', inserted: true })
  })

  it('bot_id message → recordInboxEvent 미호출, 200', async () => {
    const res = await POST(req({ ...msg, bot_id: 'B1' }))
    expect(res.status).toBe(200)
    expect(record).not.toHaveBeenCalled()
  })

  it('호출어 후보 없는 message → insert 없음, 200', async () => {
    candidate.mockResolvedValue(false)
    const res = await POST(req(msg))
    expect(res.status).toBe(200)
    expect(record).not.toHaveBeenCalled()
  })

  describe('호출어 없는 스레드 답글', () => {
    const reply = { ...msg, text: '그럼 다음은?', thread_ts: '1.0' }
    beforeEach(() => candidate.mockResolvedValue(false))

    it('요청자가 연 스레드(hasAgentThread 참) → message 로 기록', async () => {
      agentThread.mockResolvedValue(true)
      await POST(req(reply))
      expect(agentThread).toHaveBeenCalledWith('T1', 'C1', '1.0', 'U1')
      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'message',
          event: expect.objectContaining({ threadTs: '1.0' }),
        })
      )
    })
    it('에이전트 스레드가 아니면 무시', async () => {
      await POST(req(reply))
      expect(record).not.toHaveBeenCalled()
    })
    it('thread_ts 없는 최상위 메시지는 스레드 조회를 하지 않고 무시', async () => {
      agentThread.mockResolvedValue(true)
      await POST(req({ ...msg, text: '그냥' }))
      expect(agentThread).not.toHaveBeenCalled()
      expect(record).not.toHaveBeenCalled()
    })
    it('AGENT_THREAD_COMPAT_OFF=1 이면 무시', async () => {
      process.env.AGENT_THREAD_COMPAT_OFF = '1'
      agentThread.mockResolvedValue(true)
      await POST(req(reply))
      expect(agentThread).not.toHaveBeenCalled()
      expect(record).not.toHaveBeenCalled()
    })
    it('스레드 조회 DB 예외 → 500', async () => {
      agentThread.mockRejectedValue(new Error('db'))
      expect((await POST(req(reply))).status).toBe(500)
    })
  })

  it('허용되지 않은 subtype message → insert 없음', async () => {
    await POST(req({ ...msg, subtype: 'message_changed' }))
    expect(record).not.toHaveBeenCalled()
  })

  it('app_mention → 기록하고 after 로 processInbox 예약', async () => {
    const res = await POST(
      req({ type: 'app_mention', user: 'U1', channel: 'C1', ts: '1.1', text: '<@UB> 안녕' })
    )
    expect(res.status).toBe(200)
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'Ev1', teamId: 'T1', kind: 'mention' })
    )
    expect(afterMock).toHaveBeenCalledTimes(1)
    await afterMock.mock.calls[0][0]()
    expect(processInbox).toHaveBeenCalledWith(
      'in1',
      expect.objectContaining({ endsAt: expect.any(Number) })
    )
  })

  it('수신함 insert 예외 → 500 (Slack 재시도 유도)', async () => {
    record.mockRejectedValue(new Error('db down'))
    const res = await POST(req(msg))
    expect(res.status).toBe(500)
    expect(afterMock).not.toHaveBeenCalled()
  })

  it('재시도 헤더 + 이미 기록된 event_id → after 미등록, 200', async () => {
    record.mockResolvedValue({ id: 'in1', inserted: false })
    const res = await POST(req(msg, { 'x-slack-retry-num': '1' }))
    expect(res.status).toBe(200)
    expect(afterMock).not.toHaveBeenCalled()
  })

  it('재시도 헤더 + 첫 전달이 기록 전 유실 → 이번에 기록해 처리', async () => {
    await POST(req(msg, { 'x-slack-retry-num': '1' }))
    expect(afterMock).toHaveBeenCalledTimes(1)
  })

  it('호출어 후보 조회 DB 예외 → 500 (Slack 재시도 유도)', async () => {
    candidate.mockRejectedValue(new Error('db down'))
    const res = await POST(req(msg))
    expect(res.status).toBe(500)
    expect(record).not.toHaveBeenCalled()
  })
})
