/** @jest-environment node */
import {
  PURGED_SLACK_TEXT,
  deleteConversationNow,
  isPurgeEligible,
  normalizeRetentionMonths,
  processTombstones,
  purgeConversation,
  rawRetentionDeadline,
  runInquiryRetentionSweep,
} from '../retention'

const p = {
  $queryRaw: jest.fn(),
  $executeRaw: jest.fn(async () => 0),
  $transaction: jest.fn(),
  inquiryConversation: {
    findFirst: jest.fn(),
    findUnique: jest.fn(),
    findMany: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  },
  inquiryMessage: { deleteMany: jest.fn() },
  inquiryReplyDelivery: { deleteMany: jest.fn() },
  resendWebhookEvent: { deleteMany: jest.fn() },
  toolAuditLog: { updateMany: jest.fn() },
  inquirySettings: { findUnique: jest.fn(), findMany: jest.fn() },
  agentPendingAction: { findMany: jest.fn(), updateMany: jest.fn(), update: jest.fn() },
  inquirySlackTombstone: {
    upsert: jest.fn(),
    findMany: jest.fn(),
    deleteMany: jest.fn(),
    update: jest.fn(),
  },
  slackInstallation: { findUnique: jest.fn() },
}
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return p
  },
}))
const ledgerLive = jest.fn()
const drain = jest.fn()
jest.mock('@/lib/inquiry/attachments/ledger', () => ({
  ledgerLiveAttachments: (...a: unknown[]) => ledgerLive(...a),
  drainLedger: (...a: unknown[]) => drain(...a),
}))
const chatUpdate = jest.fn()
jest.mock('@/lib/slack/client', () => ({ chatUpdate: (...a: unknown[]) => chatUpdate(...a) }))
jest.mock('@/lib/slack/token-crypto', () => ({ decryptBotToken: () => 'tok' }))

const NOW = new Date('2026-12-01T00:00:00Z')
const monthsAgo = (m: number, extraDays = 1) => {
  const d = new Date(NOW)
  d.setMonth(d.getMonth() - m)
  d.setDate(d.getDate() - extraDays)
  return d
}

const row = (over = {}) => ({
  id: 'c1',
  spaceId: 's1',
  status: 'NEEDS_REPLY',
  sendState: 'IDLE',
  sendAttemptAt: null,
  replyCycle: 0,
  createdAt: monthsAgo(13),
  lastHandledAt: null,
  rawPurgedAt: null,
  identityVerifiedAt: monthsAgo(13),
  customerContextEnc: 'encrypted-context',
  customerContextIv: 'context-iv',
  customerKeyHash: 'customer-key-hash',
  slackChannelId: 'C1',
  slackMessageTs: '1.1',
  ...over,
})

const late = { value: [] as unknown[] }

beforeEach(() => {
  jest.resetAllMocks()
  ledgerLive.mockResolvedValue({ ledgerIds: [], paths: [] })
  drain.mockResolvedValue({ done: 0, failed: 0 })
  p.$transaction.mockImplementation(async (arg: unknown) =>
    Array.isArray(arg) ? Promise.all(arg) : (arg as (tx: typeof p) => unknown)(p)
  )
  p.$queryRaw.mockResolvedValue([])
  p.inquirySettings.findUnique.mockResolvedValue(null) // 기본 12개월
  p.inquirySettings.findMany.mockResolvedValue([])
  p.inquiryConversation.findFirst.mockResolvedValue(row())
  p.inquiryConversation.findUnique.mockResolvedValue(row())
  p.inquiryConversation.findMany.mockResolvedValue([])
  late.value = []
  // 파기 뒤 게시된 action(adopt 조회)과 대화의 답장 action 조회를 where 로 구분한다
  p.agentPendingAction.findMany.mockImplementation(
    async ({ where }: { where: { payload: { path: string[] } } }) =>
      where.payload.path[0] === 'purged'
        ? late.value
        : [{ id: 'a1', slackChannelId: 'C1', slackMessageTs: '2.2' }]
  )
  p.inquirySlackTombstone.findMany.mockResolvedValue([])
})

describe('만료 계산 isPurgeEligible', () => {
  const e = (over = {}, months = 12, mode: 'expire' | 'spam' | 'old' | 'manual' = 'expire') =>
    isPurgeEligible(row(over), mode, NOW, months).ok

  test('설정 개월 수별 — 6개월이면 7개월 된 건은 대상, 12개월이면 아님', () => {
    const createdAt = monthsAgo(7)
    expect(e({ createdAt }, 6)).toBe(true)
    expect(e({ createdAt }, 12)).toBe(false)
  })
  test('기준일은 lastHandledAt 이 우선(처리한 지 얼마 안 되면 대상 아님)', () => {
    expect(e({ createdAt: monthsAgo(20), lastHandledAt: monthsAgo(2) })).toBe(false)
    expect(e({ createdAt: monthsAgo(20), lastHandledAt: monthsAgo(13) })).toBe(true)
  })
  test('이미 파기됐으면 대상 아님', () => {
    expect(e({ rawPurgedAt: new Date() })).toBe(false)
  })
  test('SENDING 은 건너뜀, UNKNOWN 은 sendAttemptAt 1일 지난 뒤부터', () => {
    expect(e({ sendState: 'SENDING' })).toBe(false)
    expect(e({ sendState: 'UNKNOWN', sendAttemptAt: new Date(NOW.getTime() - 3600_000) })).toBe(
      false
    )
    expect(
      e({ sendState: 'UNKNOWN', sendAttemptAt: new Date(NOW.getTime() - 25 * 3600_000) })
    ).toBe(true)
  })
  test('스팸은 30일, 분석 기록은 3년', () => {
    const spam = { status: 'SPAM_SUSPECTED' }
    expect(e({ ...spam, createdAt: new Date(NOW.getTime() - 29 * 86400_000) }, 12, 'spam')).toBe(
      false
    )
    expect(e({ ...spam, createdAt: new Date(NOW.getTime() - 31 * 86400_000) }, 12, 'spam')).toBe(
      true
    )
    expect(e({ createdAt: monthsAgo(35) }, 12, 'old')).toBe(false)
    expect(e({ createdAt: monthsAgo(37) }, 12, 'old')).toBe(true)
  })
})

describe('purgeConversation — 조건부 파기', () => {
  test('통과하면 tombstone 기록 + 연락처·본문·해시·좌표 제거(잔존 0)', async () => {
    const r = await purgeConversation('c1', 'expire', { now: NOW })
    expect(r).toEqual({
      ok: true,
      coords: [
        { channelId: 'C1', ts: '1.1' },
        { channelId: 'C1', ts: '2.2' },
      ],
    })
    // 대화 행 잠금
    expect(p.$queryRaw).toHaveBeenCalledTimes(1)
    expect(p.$executeRaw).toHaveBeenCalled() // lock_timeout
    // 위치는 tombstone 에만 남는다
    expect(p.inquirySlackTombstone.upsert.mock.calls.map((c) => c[0].create)).toEqual([
      { spaceId: 's1', channelId: 'C1', ts: '1.1' },
      { spaceId: 's1', channelId: 'C1', ts: '2.2' },
    ])
    const data = p.inquiryConversation.update.mock.calls[0]![0].data
    expect(data).toEqual({
      contactNameEnc: null,
      contactNameIv: null,
      contactEmailEnc: null,
      contactEmailIv: null,
      contactPhoneEnc: null,
      contactPhoneIv: null,
      contactEmailHash: null,
      customerContextEnc: null,
      customerContextIv: null,
      customerKeyHash: null,
      summary: null,
      spamReason: null,
      resolvedNote: null,
      holdReason: null,
      heldAt: null,
      internalMemo: null,
      userAgent: null,
      slackChannelId: null,
      slackMessageTs: null,
      sendLockActionId: null,
      ipHash: 'purged',
      rawPurgedAt: NOW,
    })
    // 확인 시각만 분석 기록으로 남기고 고객 문맥·식별 해시는 만료한다.
    expect({ ...row(), ...data }).toMatchObject({
      identityVerifiedAt: monthsAgo(13),
      customerContextEnc: null,
      customerContextIv: null,
      customerKeyHash: null,
    })
    expect(p.inquiryMessage.deleteMany).toHaveBeenCalledWith({ where: { conversationId: 'c1' } })
    expect(p.agentPendingAction.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['a1'] } },
      data: {
        payload: { conversationId: 'c1', purged: true },
        slackChannelId: null,
        slackMessageTs: null,
      },
    })
    expect(p.inquiryConversation.delete).not.toHaveBeenCalled()
  })

  test.each(['expire', 'spam', 'old', 'manual'] as const)(
    '%s — 관련 action 의 감사 기록 인자 요약도 덮어쓴다',
    async (mode) => {
      p.inquiryConversation.findFirst.mockResolvedValue(
        row({ status: 'SPAM_SUSPECTED', createdAt: monthsAgo(40) })
      )
      p.inquiryConversation.findUnique.mockResolvedValue(
        row({ status: 'SPAM_SUSPECTED', createdAt: monthsAgo(40) })
      )
      const r = await purgeConversation('c1', mode, { now: NOW })
      expect(r.ok).toBe(true)
      expect(p.toolAuditLog.updateMany).toHaveBeenCalledWith({
        where: { spaceId: 's1', actionId: { in: ['a1'] } },
        data: { argsSummary: JSON.stringify({ conversationId: 'c1', purged: true }) },
      })
    }
  )

  test('답장 action 조회는 payload.conversationId 로(메시지 연결과 무관)', async () => {
    await purgeConversation('c1', 'expire', { now: NOW })
    expect(p.agentPendingAction.findMany.mock.calls[0]![0].where).toEqual({
      spaceId: 's1',
      actionType: 'inquiry.reply.send',
      payload: { path: ['conversationId'], equals: 'c1' },
    })
  })

  test('수동 삭제는 고객 문맥·해시가 담긴 행 전체와 메시지(cascade)를 제거한다', async () => {
    const r = await purgeConversation('c1', 'manual', { spaceId: 's1', now: NOW })
    expect(r.ok).toBe(true)
    expect(p.inquiryConversation.delete).toHaveBeenCalledWith({ where: { id: 'c1' } })
    expect(p.inquiryConversation.update).not.toHaveBeenCalled()
    expect(p.agentPendingAction.updateMany).toHaveBeenCalled()
  })

  test.each(['spam', 'old', 'manual'] as const)(
    '%s: 대화 삭제 전에 delete 모드로 원장을 만들고 커밋 뒤 drain',
    async (mode) => {
      const old = row({ status: 'SPAM_SUSPECTED', createdAt: monthsAgo(40) })
      p.inquiryConversation.findFirst.mockResolvedValue(old)
      p.inquiryConversation.findUnique.mockResolvedValue(old)
      ledgerLive.mockResolvedValue({ ledgerIds: ['L1'], paths: ['x'] })
      await purgeConversation('c1', mode, { now: NOW })
      expect(ledgerLive).toHaveBeenCalledWith(p, { conversationId: 'c1' }, 'delete', NOW)
      expect(ledgerLive.mock.invocationCallOrder[0]).toBeLessThan(
        p.inquiryConversation.delete.mock.invocationCallOrder[0]
      )
      expect(drain).toHaveBeenCalledWith(['L1'], expect.any(Date))
      expect(p.inquiryConversation.delete.mock.invocationCallOrder[0]).toBeLessThan(
        drain.mock.invocationCallOrder[0]
      )
    }
  )

  test('expire: mark 모드(행 유지)', async () => {
    ledgerLive.mockResolvedValue({ ledgerIds: ['L1'], paths: ['x'] })
    await purgeConversation('c1', 'expire', { now: NOW })
    expect(ledgerLive).toHaveBeenCalledWith(p, { conversationId: 'c1' }, 'mark', NOW)
    expect(p.inquiryConversation.delete).not.toHaveBeenCalled()
    expect(drain).toHaveBeenCalledWith(['L1'], expect.any(Date))
  })

  test('트랜잭션이 실패하면 drain 하지 않는다', async () => {
    ledgerLive.mockResolvedValue({ ledgerIds: ['L1'], paths: ['x'] })
    p.inquiryConversation.delete.mockRejectedValue(new Error('fk'))
    await expect(purgeConversation('c1', 'manual', { now: NOW })).rejects.toThrow()
    expect(drain).not.toHaveBeenCalled()
  })

  test('drain 이 던져도 파기는 성공, 원장이 없으면 drain 안 함', async () => {
    ledgerLive.mockResolvedValue({ ledgerIds: ['L1'], paths: ['x'] })
    drain.mockRejectedValue(new Error('boom'))
    expect((await purgeConversation('c1', 'manual', { now: NOW })).ok).toBe(true)
    drain.mockClear()
    ledgerLive.mockResolvedValue({ ledgerIds: [], paths: [] })
    await purgeConversation('c1', 'manual', { now: NOW })
    expect(drain).not.toHaveBeenCalled()
  })

  test('잠금 뒤 재오픈(status 변경) 경합 — 중단, 변경 없음', async () => {
    p.inquiryConversation.findUnique.mockResolvedValue(
      row({ status: 'NEEDS_REPLY', replyCycle: 1 })
    )
    const r = await purgeConversation('c1', 'expire', { now: NOW })
    expect(r).toEqual({ ok: false, reason: 'changed' })
    expect(p.inquirySlackTombstone.upsert).not.toHaveBeenCalled()
    expect(p.inquiryConversation.update).not.toHaveBeenCalled()
    expect(p.inquiryMessage.deleteMany).not.toHaveBeenCalled()
  })

  test('잠금 뒤 새 답장 action 이 생기면 중단', async () => {
    p.agentPendingAction.findMany
      .mockResolvedValueOnce([{ id: 'a1', slackChannelId: 'C1', slackMessageTs: '2.2' }])
      .mockResolvedValueOnce([
        { id: 'a1', slackChannelId: 'C1', slackMessageTs: '2.2' },
        { id: 'a2', slackChannelId: null, slackMessageTs: null },
      ])
    const r = await purgeConversation('c1', 'expire', { now: NOW })
    expect(r).toEqual({ ok: false, reason: 'changed' })
    expect(p.inquiryConversation.update).not.toHaveBeenCalled()
  })

  test('잠금 뒤 좌표가 늘면 중단', async () => {
    p.agentPendingAction.findMany
      .mockResolvedValueOnce([{ id: 'a1', slackChannelId: null, slackMessageTs: null }])
      .mockResolvedValueOnce([{ id: 'a1', slackChannelId: 'C1', slackMessageTs: '9.9' }])
    const r = await purgeConversation('c1', 'expire', { now: NOW })
    expect(r).toEqual({ ok: false, reason: 'changed' })
    expect(p.inquirySlackTombstone.upsert).not.toHaveBeenCalled()
  })

  test('잠금 뒤 SENDING 으로 전환되면 중단', async () => {
    p.inquiryConversation.findUnique.mockResolvedValue(row({ sendState: 'SENDING' }))
    const r = await purgeConversation('c1', 'expire', { now: NOW })
    expect(r).toEqual({ ok: false, reason: 'sending' })
    expect(p.inquiryConversation.update).not.toHaveBeenCalled()
  })

  test('다른 Space 문의는 not_found, 대상 아니면 not_eligible', async () => {
    p.inquiryConversation.findFirst.mockResolvedValue(null)
    expect(await purgeConversation('c1', 'manual', { spaceId: 'other' })).toEqual({
      ok: false,
      reason: 'not_found',
    })
    expect(p.inquiryConversation.findFirst.mock.calls[0]![0].where).toEqual({
      id: 'c1',
      spaceId: 'other',
    })
    p.inquiryConversation.findFirst.mockResolvedValue(row({ createdAt: monthsAgo(2) }))
    expect(await purgeConversation('c1', 'expire', { now: NOW })).toEqual({
      ok: false,
      reason: 'not_eligible',
    })
  })
})

describe('normalizeRetentionMonths', () => {
  test('허용값(3·6·12) 밖은 12', () => {
    for (const v of [0, -1, null, undefined, 5, 24, '6'])
      expect(normalizeRetentionMonths(v)).toBe(12)
    for (const v of [3, 6, 12]) expect(normalizeRetentionMonths(v)).toBe(v)
  })
  test('설정 값이 비정상(0)이어도 즉시 파기하지 않는다', async () => {
    p.inquirySettings.findUnique.mockResolvedValue({ rawRetentionMonths: 0 })
    p.inquiryConversation.findFirst.mockResolvedValue(row({ createdAt: monthsAgo(2) }))
    expect(await purgeConversation('c1', 'expire', { now: NOW })).toEqual({
      ok: false,
      reason: 'not_eligible',
    })
  })
})

describe('processTombstones', () => {
  const tomb = (id: string, over = {}) => ({
    id,
    spaceId: 's1',
    channelId: 'C1',
    ts: `${id}.0`,
    attempts: 0,
    lastError: null,
    ...over,
  })

  test('성공·message_not_found 는 삭제, 그 밖은 attempts+1·사유 코드만 남기고 유지', async () => {
    p.slackInstallation.findUnique.mockResolvedValue({ botToken: 'x', botTokenIv: 'y' })
    p.inquirySlackTombstone.findMany.mockResolvedValue([tomb('t1'), tomb('t2'), tomb('t3')])
    chatUpdate
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, error: 'message_not_found' })
      .mockResolvedValueOnce({ ok: false, error: 'token_revoked' })
    const r = await processTombstones()
    expect(r).toEqual({ cleared: 2, remaining: 1 })
    expect(p.inquirySlackTombstone.deleteMany.mock.calls.map((c) => c[0].where.id)).toEqual([
      't1',
      't2',
    ])
    expect(p.inquirySlackTombstone.update).toHaveBeenCalledWith({
      where: { id: 't3' },
      data: { attempts: { increment: 1 }, lastError: 'token_revoked' },
    })
    // 버튼·원문 없는 한 줄로 대체
    expect(chatUpdate.mock.calls[0]![1]).toMatchObject({
      channel: 'C1',
      text: PURGED_SLACK_TEXT,
      blocks: [{ type: 'section', text: { type: 'mrkdwn', text: PURGED_SLACK_TEXT } }],
    })
  })

  test('channel_not_found·not_in_channel 은 지우지 않고 사유를 남겨 재시도', async () => {
    p.slackInstallation.findUnique.mockResolvedValue({ botToken: 'x', botTokenIv: 'y' })
    p.inquirySlackTombstone.findMany.mockResolvedValue([tomb('t1'), tomb('t2')])
    chatUpdate
      .mockResolvedValueOnce({ ok: false, error: 'channel_not_found' })
      .mockResolvedValueOnce({ ok: false, error: 'not_in_channel' })
    expect(await processTombstones()).toEqual({ cleared: 0, remaining: 2 })
    expect(p.inquirySlackTombstone.deleteMany).not.toHaveBeenCalled()
    expect(p.inquirySlackTombstone.update.mock.calls.map((c) => c[0].data.lastError)).toEqual([
      'channel_not_found',
      'not_in_channel',
    ])
  })

  test('설치 해제·네트워크 오류도 미완료로 남겨 계속 재시도', async () => {
    p.inquirySlackTombstone.findMany.mockResolvedValue([tomb('t1')])
    p.slackInstallation.findUnique.mockResolvedValue(null)
    expect(await processTombstones()).toEqual({ cleared: 0, remaining: 1 })
    expect(p.inquirySlackTombstone.update.mock.calls[0]![0].data.lastError).toBe('no_installation')

    p.slackInstallation.findUnique.mockResolvedValue({ botToken: 'x', botTokenIv: 'y' })
    chatUpdate.mockRejectedValue(new Error('boom'))
    expect(await processTombstones()).toEqual({ cleared: 0, remaining: 1 })
    expect(p.inquirySlackTombstone.deleteMany).not.toHaveBeenCalled()
  })

  test('실패가 쌓여도 시도 횟수 적은 행부터 처리한다(정렬 지정)', async () => {
    await processTombstones()
    expect(p.inquirySlackTombstone.findMany.mock.calls[0]![0].orderBy).toEqual([
      { attempts: 'asc' },
      { createdAt: 'asc' },
    ])
  })

  test('파기 뒤 게시가 끝나 action 에 저장된 좌표는 tombstone 으로 옮기고 action 좌표는 비운다', async () => {
    late.value = [{ id: 'a9', spaceId: 's1', slackChannelId: 'C9', slackMessageTs: '9.9' }]
    await processTombstones()
    expect(p.inquirySlackTombstone.upsert).toHaveBeenCalledWith({
      where: { channelId_ts: { channelId: 'C9', ts: '9.9' } },
      create: { spaceId: 's1', channelId: 'C9', ts: '9.9' },
      update: {},
    })
    expect(p.agentPendingAction.update).toHaveBeenCalledWith({
      where: { id: 'a9' },
      data: { slackChannelId: null, slackMessageTs: null },
    })
    // 좌표를 지정한 호출(고객 삭제 직후 처리)은 이 정리를 하지 않는다
    p.inquirySlackTombstone.upsert.mockClear()
    await processTombstones({ coords: [{ channelId: 'C1', ts: '1.1' }] })
    expect(p.inquirySlackTombstone.upsert).not.toHaveBeenCalled()
  })

  test('deleteConversationNow — 남은 Slack 메시지 수를 돌려준다', async () => {
    p.slackInstallation.findUnique.mockResolvedValue({ botToken: 'x', botTokenIv: 'y' })
    p.inquirySlackTombstone.findMany.mockResolvedValue([tomb('t1'), tomb('t2')])
    chatUpdate.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false, error: 'x' })
    const r = await deleteConversationNow('s1', 'c1')
    expect(r).toEqual({ ok: true, slackRemaining: 1 })
  })
})

describe('runInquiryRetentionSweep — 선정', () => {
  test('만료 대상 조회는 Space 별 개월 수·UNKNOWN 1일 조건을 쓰고, 스팸 30일·3년 행은 삭제', async () => {
    p.inquirySettings.findMany.mockResolvedValue([{ spaceId: 's1', rawRetentionMonths: 6 }])
    p.inquiryConversation.findMany.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) => {
        if (where.status === 'SPAM_SUSPECTED') return [{ id: 'spam1' }]
        if (where.rawPurgedAt === null)
          return (where.spaceId as { in?: string[] }).in ? [{ id: 'exp1' }] : []
        return [{ id: 'old1' }]
      }
    )
    p.inquiryConversation.findFirst.mockImplementation(
      async ({ where }: { where: { id: string } }) =>
        where.id === 'spam1'
          ? row({ id: 'spam1', status: 'SPAM_SUSPECTED', createdAt: monthsAgo(2) })
          : where.id === 'old1'
            ? row({ id: 'old1', createdAt: monthsAgo(40) })
            : row({ id: 'exp1', createdAt: monthsAgo(7) })
    )
    p.inquiryConversation.findUnique.mockImplementation(
      async ({ where }: { where: { id: string } }) =>
        where.id === 'spam1'
          ? row({ id: 'spam1', status: 'SPAM_SUSPECTED', createdAt: monthsAgo(2) })
          : where.id === 'old1'
            ? row({ id: 'old1', createdAt: monthsAgo(40) })
            : row({ id: 'exp1', createdAt: monthsAgo(7) })
    )
    p.inquirySettings.findUnique.mockResolvedValue({ rawRetentionMonths: 6 })
    p.slackInstallation.findUnique.mockResolvedValue(null)
    p.inquiryReplyDelivery.deleteMany.mockResolvedValue({ count: 2 })
    p.resendWebhookEvent.deleteMany.mockResolvedValue({ count: 3 })
    const out = await runInquiryRetentionSweep(NOW)
    // 워크덱 기본 발송 원장 90일·웹훅 이벤트 30일 — 메시지·대화 파기와 별개로 지운다
    expect(out).toMatchObject({ deliveriesDeleted: 2, webhookEventsDeleted: 3 })
    expect(p.inquiryReplyDelivery.deleteMany.mock.calls[0][0].where.createdAt.lt).toEqual(
      new Date(NOW.getTime() - 90 * 24 * 60 * 60 * 1000)
    )
    expect(p.resendWebhookEvent.deleteMany.mock.calls[0][0].where.createdAt.lt).toEqual(
      new Date(NOW.getTime() - 30 * 24 * 60 * 60 * 1000)
    )
    expect(out).toMatchObject({ expired: 1, spamDeleted: 1, oldDeleted: 1, skipped: 0 })
    // 삭제는 스팸·3년 행만, 원문 만료는 행 유지
    expect(p.inquiryConversation.delete.mock.calls.map((c) => c[0].where.id)).toEqual([
      'spam1',
      'old1',
    ])
    expect(p.inquiryConversation.update.mock.calls.map((c) => c[0].where.id)).toEqual(['exp1'])
    // 6개월 그룹 조회에 s1, 설정 없는 Space 그룹은 notIn
    const expireWheres = p.inquiryConversation.findMany.mock.calls
      .map((c) => c[0].where)
      .filter((w: Record<string, unknown>) => w.rawPurgedAt === null)
    expect(expireWheres[0].spaceId).toEqual({ in: ['s1'] })
    expect(expireWheres[1].spaceId).toEqual({ notIn: ['s1'] })
  })
})

describe('rawRetentionDeadline', () => {
  test('lastHandledAt 이 없으면 createdAt 기준', () => {
    expect(
      rawRetentionDeadline({ lastHandledAt: null, createdAt: new Date(2026, 0, 10) }, 12)
    ).toEqual(new Date(2027, 0, 10))
  })
  test('lastHandledAt 이 있으면 그것이 기준', () => {
    expect(
      rawRetentionDeadline(
        { lastHandledAt: new Date(2026, 5, 1), createdAt: new Date(2026, 0, 10) },
        6
      )
    ).toEqual(new Date(2026, 11, 1))
  })
})
