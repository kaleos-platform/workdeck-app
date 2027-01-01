/** @jest-environment node */
import { runInquiryTriageSweep } from '../triage-sweep'

const p = {
  inquiryConversation: {
    updateMany: jest.fn(),
    findMany: jest.fn(),
    findUnique: jest.fn(),
    update: jest.fn(),
  },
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
const propose = jest.fn()
jest.mock('../reply', () => ({ proposeInquiryReply: (...a: unknown[]) => propose(...a) }))
jest.mock('../ai-triage', () => ({
  triageConversation: (...a: unknown[]) => triage(...a),
  TRIAGE_MAX_ATTEMPTS: 3,
}))
const postNew = jest.fn()
jest.mock('../notify', () => ({
  ...jest.requireActual('../notify'),
  postInquiryNew: (...a: unknown[]) => postNew(...a),
}))
const confirmWorkdeck = jest.fn()
jest.mock('../workdeck-send', () => ({
  confirmWorkdeckSends: (...a: unknown[]) => confirmWorkdeck(...a),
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

/** 쿼리 모양으로 어느 단계의 findMany 인지 구분해 응답한다(호출 순서에 기대지 않음) */
function convQueries(q: { pending?: unknown[]; notify?: unknown[][]; orphan?: unknown[] }) {
  const notify = [...(q.notify ?? [])]
  p.inquiryConversation.findMany.mockImplementation(
    async ({ where }: { where: Record<string, unknown> }) => {
      if (where.triageState === 'PENDING') return q.pending ?? []
      if (where.status === 'DRAFT_READY') return q.orphan ?? []
      if (where.triageState) return notify.shift() ?? []
      return []
    }
  )
}

beforeEach(() => {
  jest.clearAllMocks()
  confirmWorkdeck.mockResolvedValue({ confirmed: 0, released: 0, gaveUp: 0 })
  p.inquiryConversation.updateMany.mockResolvedValue({ count: 0 })
  p.inquiryConversation.findMany.mockResolvedValue([])
  p.inquiryMessage.findMany.mockResolvedValue([])
  p.agentPendingAction.findMany.mockResolvedValue([])
  p.inquiryConversation.findUnique.mockResolvedValue(null)
  p.inquiryFollowupLog.deleteMany.mockResolvedValue({ count: 0 })
})

it('분석 재시도·알림 재시도·초안 복구 조회는 파기된 문의를 제외한다', async () => {
  await runInquiryTriageSweep()
  const wheres = p.inquiryConversation.findMany.mock.calls.map((c) => c[0].where)
  const targeted = wheres.filter(
    (w: Record<string, unknown>) => w.triageState !== undefined || w.status === 'DRAFT_READY'
  )
  expect(targeted).toHaveLength(3)
  for (const w of targeted) expect(w.rawPurgedAt).toBeNull()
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
  convQueries({ pending: [{ id: 'c9' }] })
  await runInquiryTriageSweep()
  expect(triage).toHaveBeenCalledWith('c9')
})

it('Slack 재시도 쿼리는 스팸·시도 3회 이상을 거르고, form_hourly_cap 은 게시 안 함', async () => {
  convQueries({
    notify: [[notifyConv({ messages: [{ aiMeta: { aiSkipped: 'form_hourly_cap' } }] })]],
  })
  await runInquiryTriageSweep()
  const where = p.inquiryConversation.findMany.mock.calls
    .map((c) => c[0].where)
    .find((w) => w.triageState?.in)
  expect(where).toMatchObject({
    triageState: { in: ['DONE', 'FAILED'] },
    notifiedAt: null,
    notifyAttempts: { lt: 3 },
  })
  expect(where.OR).toEqual([
    { status: { in: ['NEEDS_REPLY', 'DRAFT_READY'] } },
    { status: 'ON_HOLD', createdAt: { gte: expect.any(Date) } },
  ])
  expect(postNew).not.toHaveBeenCalled()
  expect(notifyAction).not.toHaveBeenCalled()
  // 알림 대상 아님 표시(시도 횟수 최대)로 다음 실행에서 재조회되지 않는다
  expect(p.inquiryConversation.updateMany).toHaveBeenCalledWith({
    where: { id: 'c1', notifiedAt: null },
    data: { notifyAttempts: 3 },
  })
})

it('부적격 10건이 앞에 있어도 다음 실행에서 적격 건이 처리된다', async () => {
  // DB 흉내: 시도 횟수 3 으로 표시된 행은 재조회되지 않는다
  const rows = [
    ...Array.from({ length: 10 }, (_, i) =>
      notifyConv({ id: `x${i}`, messages: [{ aiMeta: { aiSkipped: 'form_hourly_cap' } }] })
    ),
    notifyConv({ id: 'ok' }),
  ] as { id: string; notifyAttempts: number }[]
  p.inquiryConversation.findMany.mockImplementation(
    async ({ where, take }: { where: Record<string, unknown>; take: number }) =>
      where.triageState === 'PENDING' || where.status === 'DRAFT_READY'
        ? []
        : rows.filter((r) => r.notifyAttempts < 3).slice(0, take)
  )
  p.inquiryConversation.updateMany.mockImplementation(
    async ({ where, data }: { where: { id?: string }; data: { notifyAttempts?: number } }) => {
      const r = rows.find((x) => x.id === where.id)
      if (r && data.notifyAttempts !== undefined) r.notifyAttempts = data.notifyAttempts
      return { count: 1 }
    }
  )
  postNew.mockResolvedValue({ ok: true })
  await runInquiryTriageSweep()
  expect(postNew).not.toHaveBeenCalled()
  await runInquiryTriageSweep()
  expect(postNew).toHaveBeenCalledWith('ok', { final: true })
})

it('초안 action 없으면 초안 없는 알림', async () => {
  convQueries({ notify: [[notifyConv()]] })
  postNew.mockResolvedValue({ ok: true })
  const r = await runInquiryTriageSweep()
  expect(postNew).toHaveBeenCalledWith('c1', { final: true })
  expect(r.notified).toBe(1)
})

it('action 에 이미 ts 가 있으면 재게시 없이 notifiedAt 만', async () => {
  convQueries({ notify: [[notifyConv()]] })
  p.inquiryMessage.findMany.mockResolvedValueOnce([{ pendingActionId: 'a1' }])
  p.agentPendingAction.findUnique.mockResolvedValue({
    id: 'a1',
    status: 'PENDING',
    slackChannelId: 'C',
    slackMessageTs: '1.2',
  })
  p.inquiryConversation.updateMany.mockResolvedValue({ count: 1 })
  await runInquiryTriageSweep()
  expect(notifyAction).not.toHaveBeenCalled()
  expect(p.inquiryConversation.update.mock.calls[0][0].data.notifiedAt).toBeInstanceOf(Date)
})

it('ts 없는 PENDING action 은 notifyPendingAction 으로 재전송', async () => {
  convQueries({ notify: [[notifyConv()]] })
  p.inquiryMessage.findMany.mockResolvedValueOnce([{ pendingActionId: 'a1' }])
  p.agentPendingAction.findUnique.mockResolvedValue({
    id: 'a1',
    status: 'PENDING',
    slackChannelId: null,
    slackMessageTs: null,
  })
  p.inquiryConversation.updateMany.mockResolvedValue({ count: 1 })
  notifyAction.mockResolvedValue({ ok: true, channelId: 'C', ts: '1.2' })
  await runInquiryTriageSweep()
  expect(notifyAction).toHaveBeenCalledWith('a1')
  // 루트 → 카드 순서
  expect(postNew.mock.calls).toEqual([['c1', { final: false }]])
  expect(postNew.mock.invocationCallOrder[0]).toBeLessThan(
    notifyAction.mock.invocationCallOrder[0]!
  )
})

it('시도권을 못 잡으면 재전송 안 함(중복 방지)', async () => {
  convQueries({ notify: [[notifyConv()]] })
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

it('유효 action 100건이 앞에 있어도 끝난 action 의 DRAFT_READY 는 NEEDS_REPLY 로', async () => {
  // 끝난 action 만 조회하므로 유효 action 대화는 쿼리에 나오지 않는다
  p.agentPendingAction.findMany.mockResolvedValue([
    { payload: { conversationId: 'c1', messageId: 'm1' } },
    { payload: { conversationId: 'c2', messageId: 'old' } }, // 다시 만든 초안 — 건드리지 않음
  ])
  // 대화는 id IN 한 번으로 조회한다
  p.inquiryConversation.findMany.mockImplementation(
    async ({ where }: { where: { id?: { in: string[] } } }) =>
      where.id
        ? where.id.in.map((id) => ({
            id,
            status: 'DRAFT_READY',
            sendState: 'IDLE',
            messages: [{ id: id === 'c1' ? 'm1' : 'm2', pendingActionId: 'a' }],
          }))
        : []
  )
  p.inquiryConversation.updateMany.mockResolvedValue({ count: 1 })
  const r = await runInquiryTriageSweep()
  expect(r.draftsReopened).toBe(1)
  const q = p.agentPendingAction.findMany.mock.calls[0][0]
  expect(q.where.status).toEqual({ in: ['EXPIRED', 'REJECTED', 'FAILED'] })
  expect(q.where.updatedAt.gte).toBeInstanceOf(Date)
  // 대화 조회는 개별 findUnique 가 아니라 id IN 한 번
  expect(p.inquiryConversation.findUnique).not.toHaveBeenCalled()
  const idQueries = p.inquiryConversation.findMany.mock.calls.filter((c) => c[0].where.id)
  expect(idQueries).toHaveLength(1)
  expect(idQueries[0][0].where.id.in.sort()).toEqual(['c1', 'c2'])
})

it('만료 초안 되돌리기는 ON_HOLD 를 건드리지 않는다', async () => {
  p.agentPendingAction.findMany.mockResolvedValue([
    { payload: { conversationId: 'c1', messageId: 'm1' } },
  ])
  p.inquiryConversation.findMany.mockImplementation(
    async ({ where }: { where: { id?: { in: string[] } } }) =>
      where.id
        ? [
            {
              id: 'c1',
              status: 'ON_HOLD',
              sendState: 'IDLE',
              messages: [{ id: 'm1', pendingActionId: 'a' }],
            },
          ]
        : []
  )
  p.inquiryConversation.updateMany.mockResolvedValue({ count: 1 })
  const r = await runInquiryTriageSweep()
  expect(r.draftsReopened).toBe(0)
  expect(
    p.inquiryConversation.updateMany.mock.calls.some(
      (c) => (c[0].data as { status?: string }).status === 'NEEDS_REPLY'
    )
  ).toBe(false)
})

it('분석 재시도·FAILED 전환은 시도권 리스(2분)가 끝난 건만 대상', async () => {
  const now = new Date('2026-11-30T12:00:00Z')
  convQueries({ pending: [] })
  await runInquiryTriageSweep(now)
  const lease = {
    OR: [{ triageClaimedAt: null }, { triageClaimedAt: { lt: new Date(now.getTime() - 120_000) } }],
  }
  expect(p.inquiryConversation.updateMany.mock.calls[0][0].where).toMatchObject(lease)
  const pendingWhere = p.inquiryConversation.findMany.mock.calls
    .map((c) => c[0].where)
    .find((w) => w.triageState === 'PENDING')
  expect(pendingWhere).toMatchObject(lease)
})

it('Slack 재시도 INBOUND 조회는 가장 오래된 메시지를 고른다', async () => {
  convQueries({ notify: [[]] })
  await runInquiryTriageSweep()
  const q = p.inquiryConversation.findMany.mock.calls
    .map((c) => c[0])
    .find((x) => x.where.triageState?.in)
  expect(q.select.messages.orderBy).toEqual({ createdAt: 'asc' })
})

it('루트가 이미 있으면 카드만 다시 보낸다(루트 중복 없음)', async () => {
  convQueries({ notify: [[notifyConv({ slackMessageTs: '9.9' })]] })
  p.inquiryMessage.findMany.mockResolvedValueOnce([{ pendingActionId: 'a1' }])
  p.agentPendingAction.findUnique.mockResolvedValue({
    id: 'a1',
    status: 'PENDING',
    slackMessageTs: null,
  })
  p.inquiryConversation.updateMany.mockResolvedValue({ count: 1 })
  notifyAction.mockResolvedValue({ ok: true, channelId: 'C', ts: '1.2' })
  await runInquiryTriageSweep()
  expect(postNew).not.toHaveBeenCalled()
  expect(notifyAction).toHaveBeenCalledWith('a1')
})

it('ON_HOLD 는 최근 1일 접수분만 루트 게시 — 남은 action 이 있어도 카드는 없다', async () => {
  const now = new Date('2027-01-01T12:00:00Z')
  const ago = (hours: number) => new Date(now.getTime() - hours * 3600_000)
  const rows = [
    { ...notifyConv({ id: 'new', status: 'ON_HOLD' }), createdAt: ago(1) },
    { ...notifyConv({ id: 'old', status: 'ON_HOLD' }), createdAt: ago(25) },
  ]
  // DB 흉내: OR 의 ON_HOLD 기간 조건 적용
  p.inquiryConversation.findMany.mockImplementation(
    async ({ where }: { where: { OR?: { createdAt?: { gte: Date } }[] } }) =>
      where.OR?.[1]?.createdAt
        ? rows.filter((r) => r.createdAt >= where.OR![1]!.createdAt!.gte)
        : []
  )
  p.inquiryMessage.findMany.mockResolvedValue([{ pendingActionId: 'a1' }])
  postNew.mockResolvedValue({ ok: true })
  await runInquiryTriageSweep(now)
  expect(postNew.mock.calls).toEqual([['new', { final: true }]])
  expect(notifyAction).not.toHaveBeenCalled()
})

describe('승인 요청 생성 실패 복구', () => {
  const orphan = (attempts: number) => ({
    id: 'c1',
    spaceId: 's1',
    notifyAttempts: attempts,
    messages: [{ id: 'm1', pendingActionId: null }],
  })
  it('proposeInquiryReply 재시도 후 ts 있으면 notifiedAt 기록', async () => {
    convQueries({ orphan: [orphan(0)] })
    p.inquiryConversation.updateMany.mockResolvedValue({ count: 1 })
    propose.mockResolvedValue({ actionId: 'a1' })
    p.agentPendingAction.findUnique.mockResolvedValue({
      slackChannelId: 'C',
      slackMessageTs: '1.2',
    })
    const r = await runInquiryTriageSweep()
    expect(propose.mock.calls[0][0]).toMatchObject({
      conversationId: 'c1',
      messageId: 'm1',
      source: 'SYSTEM',
    })
    expect(r.proposeRecovered).toBe(1)
    expect(postNew).toHaveBeenCalledWith('c1', { final: false })
    expect(postNew.mock.invocationCallOrder[0]).toBeLessThan(propose.mock.invocationCallOrder[0]!)
    expect(p.inquiryConversation.updateMany).toHaveBeenCalledWith({
      where: { id: 'c1', notifiedAt: null },
      data: { notifiedAt: expect.any(Date) },
    })
  })
  it('두 번 실패한 건은 초안 없는 알림으로 폴백', async () => {
    convQueries({ orphan: [orphan(2)] })
    postNew.mockResolvedValue({ ok: true })
    await runInquiryTriageSweep()
    expect(propose).not.toHaveBeenCalled()
    expect(postNew).toHaveBeenCalledWith('c1', { final: true })
  })
  it('재시도가 또 실패하면 로그만 남기고 계속(본문 미포함)', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    convQueries({ orphan: [orphan(0)] })
    p.inquiryConversation.updateMany.mockResolvedValue({ count: 1 })
    propose.mockRejectedValue(new Error('본문 secret'))
    await runInquiryTriageSweep()
    expect(JSON.stringify(spy.mock.calls)).not.toContain('secret')
    spy.mockRestore()
  })
})

it('워크덱 기본 발송 결과 불명 자동 확정을 sweep 이 부르고 결과를 합산한다', async () => {
  confirmWorkdeck.mockResolvedValue({ confirmed: 2, released: 1, gaveUp: 3 })
  const out = await runInquiryTriageSweep()
  expect(confirmWorkdeck).toHaveBeenCalledTimes(1)
  expect(out).toMatchObject({ workdeckConfirmed: 2, workdeckReleased: 1, workdeckGaveUp: 3 })
})

it('자동 확정이 던져도 나머지 sweep 은 계속된다', async () => {
  confirmWorkdeck.mockRejectedValue(new Error('boom'))
  const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined)
  const out = await runInquiryTriageSweep()
  expect(out).toMatchObject({ workdeckConfirmed: 0 })
  spy.mockRestore()
})
