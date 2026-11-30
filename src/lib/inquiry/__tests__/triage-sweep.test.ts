/** @jest-environment node */
import { runInquiryTriageSweep } from '../triage-sweep'

const p = {
  inquiryConversation: { updateMany: jest.fn(), findMany: jest.fn(), update: jest.fn() },
  inquiryMessage: { findMany: jest.fn() },
  inquiryFollowupLog: { deleteMany: jest.fn() },
  agentPendingAction: { findUnique: jest.fn(), findMany: jest.fn() },
}
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return p
  },
}))
const triage = jest.fn()
jest.mock('../ai-triage', () => ({
  triageConversation: (...a: unknown[]) => triage(...a),
  TRIAGE_MAX_ATTEMPTS: 3,
}))
const noDraft = jest.fn()
jest.mock('../notify', () => ({
  ...jest.requireActual('../notify'),
  postInquiryNoDraft: (...a: unknown[]) => noDraft(...a),
}))
const notifyAction = jest.fn()
jest.mock('@/lib/slack/notify-pending-action', () => ({
  notifyPendingAction: (...a: unknown[]) => notifyAction(...a),
}))

const notifyConv = (over = {}) => ({
  id: 'c1',
  status: 'NEEDS_REPLY',
  notifyAttempts: 0,
  messages: [{ aiMeta: {} }],
  ...over,
})

beforeEach(() => {
  jest.clearAllMocks()
  p.inquiryConversation.updateMany.mockResolvedValue({ count: 0 })
  p.inquiryConversation.findMany.mockResolvedValue([])
  p.inquiryMessage.findMany.mockResolvedValue([])
  p.agentPendingAction.findMany.mockResolvedValue([])
  p.inquiryFollowupLog.deleteMany.mockResolvedValue({ count: 0 })
})

it('3회 시도한 PENDING 은 FAILED, SENDING 5분 초과는 UNKNOWN', async () => {
  await runInquiryTriageSweep()
  const wheres = p.inquiryConversation.updateMany.mock.calls.map((c) => c[0])
  expect(wheres[0]).toMatchObject({
    where: { triageState: 'PENDING', triageAttempts: { gte: 3 } },
    data: { triageState: 'FAILED' },
  })
  expect(wheres[1]).toMatchObject({
    where: { sendState: 'SENDING' },
    data: { sendState: 'UNKNOWN' },
  })
})

it('PENDING 재시도 대상에 triageConversation 호출', async () => {
  p.inquiryConversation.findMany.mockResolvedValueOnce([{ id: 'c9' }])
  await runInquiryTriageSweep()
  expect(triage).toHaveBeenCalledWith('c9')
})

it('Slack 재시도 쿼리는 스팸·시도 3회 이상을 거르고, form_hourly_cap 은 게시 안 함', async () => {
  p.inquiryConversation.findMany
    .mockResolvedValueOnce([]) // pending
    .mockResolvedValueOnce([
      notifyConv({ messages: [{ aiMeta: { aiSkipped: 'form_hourly_cap' } }] }),
    ])
  await runInquiryTriageSweep()
  const where = p.inquiryConversation.findMany.mock.calls[1][0].where
  expect(where).toMatchObject({
    triageState: { in: ['DONE', 'FAILED'] },
    notifiedAt: null,
    notifyAttempts: { lt: 3 },
    status: { not: 'SPAM_SUSPECTED' },
  })
  expect(noDraft).not.toHaveBeenCalled()
  expect(notifyAction).not.toHaveBeenCalled()
})

it('초안 action 없으면 초안 없는 알림', async () => {
  p.inquiryConversation.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([notifyConv()])
  noDraft.mockResolvedValue({ ok: true })
  const r = await runInquiryTriageSweep()
  expect(noDraft).toHaveBeenCalledWith('c1')
  expect(r.notified).toBe(1)
})

it('action 에 이미 ts 가 있으면 재게시 없이 notifiedAt 만', async () => {
  p.inquiryConversation.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([notifyConv()])
  p.inquiryMessage.findMany.mockResolvedValueOnce([{ pendingActionId: 'a1' }])
  p.agentPendingAction.findUnique.mockResolvedValue({
    id: 'a1',
    status: 'PENDING',
    slackChannelId: 'C',
    slackMessageTs: '1.2',
  })
  p.inquiryConversation.updateMany
    .mockResolvedValueOnce({ count: 0 })
    .mockResolvedValueOnce({ count: 0 })
    .mockResolvedValue({ count: 1 })
  await runInquiryTriageSweep()
  expect(notifyAction).not.toHaveBeenCalled()
  expect(p.inquiryConversation.update.mock.calls[0][0].data.notifiedAt).toBeInstanceOf(Date)
})

it('ts 없는 PENDING action 은 notifyPendingAction 으로 재전송', async () => {
  p.inquiryConversation.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([notifyConv()])
  p.inquiryMessage.findMany.mockResolvedValueOnce([{ pendingActionId: 'a1' }])
  p.agentPendingAction.findUnique.mockResolvedValue({
    id: 'a1',
    status: 'PENDING',
    slackChannelId: null,
    slackMessageTs: null,
  })
  p.inquiryConversation.updateMany
    .mockResolvedValueOnce({ count: 0 })
    .mockResolvedValueOnce({ count: 0 })
    .mockResolvedValue({ count: 1 })
  notifyAction.mockResolvedValue({ ok: true, channelId: 'C', ts: '1.2' })
  await runInquiryTriageSweep()
  expect(notifyAction).toHaveBeenCalledWith('a1')
})

it('시도권을 못 잡으면 재전송 안 함(중복 방지)', async () => {
  p.inquiryConversation.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([notifyConv()])
  p.inquiryMessage.findMany.mockResolvedValueOnce([{ pendingActionId: 'a1' }])
  p.agentPendingAction.findUnique.mockResolvedValue({
    id: 'a1',
    status: 'PENDING',
    slackChannelId: null,
    slackMessageTs: null,
  })
  await runInquiryTriageSweep() // updateMany 전부 count 0
  expect(notifyAction).not.toHaveBeenCalled()
})

it('만료·거절된 초안의 DRAFT_READY 는 NEEDS_REPLY 로', async () => {
  p.inquiryConversation.findMany
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ id: 'c1', messages: [{ pendingActionId: 'a1' }] }])
  p.agentPendingAction.findMany.mockResolvedValue([{ id: 'a1' }])
  p.inquiryConversation.updateMany.mockResolvedValue({ count: 1 })
  const r = await runInquiryTriageSweep()
  expect(r.draftsReopened).toBe(1)
})
