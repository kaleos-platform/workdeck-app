/** @jest-environment node */
import {
  setInternalMemo,
  holdConversation,
  unholdConversation,
  recoverUnknownSend,
  reopenConversation,
  resolveWithoutReply,
  sendWebReply,
  SLACK_ALREADY_APPROVED,
} from '../conversation-ops'

const p = {
  inquiryConversation: { findFirst: jest.fn(), updateMany: jest.fn(), update: jest.fn() },
  inquiryReplyDelivery: { findFirst: jest.fn() },
  $queryRaw: jest.fn(),
  inquiryMessage: { findMany: jest.fn(), create: jest.fn(), findFirst: jest.fn(async () => null) },
  inquiryKnowledgeItem: { findMany: jest.fn() },
  agentPendingAction: { findMany: jest.fn() },
  $transaction: jest.fn(),
}
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return p
  },
}))
const decide = jest.fn()
jest.mock('@/lib/agent/actions/decide', () => ({
  decideAction: (...a: unknown[]) => decide(...a),
}))
const propose = jest.fn()
jest.mock('../reply', () => ({ proposeInquiryReply: (...a: unknown[]) => propose(...a) }))
jest.mock('../brand-setting', () => ({
  loadBrandSetting: async () => ({ requiredInfo: [], replyTemplateMd: '', signatureMd: '' }),
}))
jest.mock('../ai-triage', () => ({
  findUnsupportedFigures: jest.requireActual('../ai-triage').findUnsupportedFigures,
  findUnsupportedLinks: jest.requireActual('../ai-triage').findUnsupportedLinks,
  linkKnowledgeOf: jest.requireActual('../ai-triage').linkKnowledgeOf,
}))

const rejected = { status: 200, outcome: { ok: false, status: 'REJECTED' } }
const conflict = { status: 409, outcome: { ok: false, status: 'CONFLICT', message: 'x' } }

function setConv(over = {}) {
  p.inquiryConversation.findFirst.mockResolvedValue({
    status: 'DRAFT_READY',
    sendState: 'IDLE',
    brandId: 'b1',
    rawPurgedAt: null,
    ...over,
  })
}
function setPending(ids: string[]) {
  p.inquiryMessage.findMany.mockResolvedValue(ids.map((id) => ({ pendingActionId: id })))
  p.agentPendingAction.findMany.mockResolvedValue(ids.map((id) => ({ id })))
}

beforeEach(() => {
  jest.resetAllMocks()
  p.inquiryConversation.updateMany.mockResolvedValue({ count: 1 })
  p.$transaction.mockImplementation(async (fn: (t: typeof p) => unknown) => fn(p))
  p.inquiryMessage.create.mockResolvedValue({ id: 'm-new' })
  p.inquiryKnowledgeItem.findMany.mockResolvedValue([
    { id: 'k1', brandId: null, visibility: 'INTERNAL', question: '단가', answer: '단가 1,000원' },
  ])
  setConv()
  setPending([])
})

describe('웹 수정 발송 — 링크 경고', () => {
  test('근거 없는 URL 은 missingInfo 에 담기지만 웹 발송(webReviewed 승인)은 막히지 않는다', async () => {
    propose.mockResolvedValue({ actionId: 'a-new' })
    decide.mockResolvedValueOnce({ status: 200, outcome: { ok: true, status: 'EXECUTED' } })
    const r = await sendWebReply('s1', 'c1', 'u1', '자세한 내용은 https://evil.example 참고')
    const data = p.inquiryMessage.create.mock.calls[0]![0].data
    expect(data.aiMeta.missingInfo).toEqual(['근거 없는 링크: https://evil.example'])
    expect(decide).toHaveBeenCalledWith('u1', 'a-new', 'approve', { webReviewed: true })
    expect(r).toMatchObject({ ok: true, outcome: 'SENT' })
  })
})

describe('웹 수정 발송 — 응대 지식 항목', () => {
  test('공개 항목에만 있는 금액도 경고 없음(웹 발송은 gap 을 건드리지 않는다)', async () => {
    p.inquiryKnowledgeItem.findMany.mockResolvedValue([
      { id: 'k2', brandId: null, visibility: 'PUBLIC', question: '샘플', answer: '샘플비 3,500원' },
    ])
    propose.mockResolvedValue({ actionId: 'a-new' })
    decide.mockResolvedValueOnce({ status: 200, outcome: { ok: true, status: 'EXECUTED' } })
    await sendWebReply('s1', 'c1', 'u1', '샘플비는 3,500원입니다')
    expect(p.inquiryMessage.create.mock.calls[0]![0].data.aiMeta.missingInfo).toEqual([])
    expect(JSON.stringify(p.inquiryConversation.updateMany.mock.calls)).not.toContain(
      'knowledgeGapAt'
    )
  })
  test('경고가 있어도 knowledgeGapAt 을 설정하지 않는다(사람이 쓴 초안은 갭 기준이 아님)', async () => {
    propose.mockResolvedValue({ actionId: 'a-new' })
    decide.mockResolvedValueOnce({ status: 200, outcome: { ok: true, status: 'EXECUTED' } })
    await sendWebReply('s1', 'c1', 'u1', '단가는 9,999원입니다')
    expect(
      p.inquiryMessage.create.mock.calls[0]![0].data.aiMeta.missingInfo.length
    ).toBeGreaterThan(0)
    expect(JSON.stringify(p.inquiryConversation.updateMany.mock.calls)).not.toContain(
      'knowledgeGapAt'
    )
  })
})

describe('웹 수정 발송(supersede)', () => {
  test('초안 저장 직전 파기됐으면(조건부 갱신 0건) 409, 메시지·action 없음', async () => {
    p.inquiryConversation.updateMany.mockResolvedValue({ count: 0 })
    const r = await sendWebReply('s1', 'c1', 'u1', '답장 본문')
    expect(r).toEqual({ ok: false, status: 409, message: '원문이 파기된 문의입니다' })
    expect(p.inquiryConversation.updateMany.mock.calls[0]![0].where).toEqual({
      id: 'c1',
      spaceId: 's1',
      rawPurgedAt: null,
    })
    expect(p.inquiryMessage.create).not.toHaveBeenCalled()
    expect(propose).not.toHaveBeenCalled()
  })

  test('기존 action 거절 실패 → 409, 새 메시지·action 없음', async () => {
    setPending(['a-old'])
    decide.mockResolvedValue(conflict)
    const r = await sendWebReply('s1', 'c1', 'u1', '답장 본문')
    expect(r).toEqual({ ok: false, status: 409, message: SLACK_ALREADY_APPROVED })
    expect(p.inquiryMessage.create).not.toHaveBeenCalled()
    expect(propose).not.toHaveBeenCalled()
    expect(decide).toHaveBeenCalledTimes(1)
  })

  test('성공 → 기존 REJECTED 호출·새 메시지(본문 그대로, source web)·새 action·webReviewed 승인', async () => {
    setPending(['a-old'])
    decide.mockResolvedValueOnce(rejected)
    propose.mockResolvedValue({ actionId: 'a-new' })
    decide.mockResolvedValueOnce({
      status: 200,
      outcome: { ok: false, status: 'FAILED', error: '발송 채널 미연결' },
    })
    const r = await sendWebReply('s1', 'c1', 'u1', '단가는 2,500원입니다')
    expect(decide).toHaveBeenNthCalledWith(1, 'u1', 'a-old', 'reject')
    const data = p.inquiryMessage.create.mock.calls[0]![0].data
    expect(data.bodyText).toBe('단가는 2,500원입니다')
    expect(data.direction).toBe('OUTBOUND_DRAFT')
    expect(data.createdBy).toBe('u1')
    expect(data.aiMeta.source).toBe('web')
    expect(data.aiMeta.missingInfo).toEqual(['근거 없는 수치: 2,500원'])
    expect(propose).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: 'm-new',
        source: 'WEB',
        requesterUserId: 'u1',
        actor: { type: 'user', id: 'u1' },
        // 곧바로 웹 승인되므로 Slack 승인 카드는 만들지 않는다
        skipNotify: true,
      })
    )
    expect(decide).toHaveBeenNthCalledWith(2, 'u1', 'a-new', 'approve', { webReviewed: true })
    expect(r).toEqual({
      ok: true,
      outcome: 'FAILED',
      message: '발송 채널 미연결',
      actionId: 'a-new',
    })
  })

  test.each([
    ['REPLIED', 'IDLE'],
    ['RESOLVED_NO_REPLY', 'IDLE'],
    ['SPAM_SUSPECTED', 'IDLE'],
    ['NEEDS_REPLY', 'SENDING'],
    ['NEEDS_REPLY', 'UNKNOWN'],
  ])('%s/%s 는 거부 — 아무것도 만들지 않음', async (status, sendState) => {
    setConv({ status, sendState })
    const r = await sendWebReply('s1', 'c1', 'u1', 'x')
    expect(r.ok).toBe(false)
    expect(decide).not.toHaveBeenCalled()
    expect(p.inquiryMessage.create).not.toHaveBeenCalled()
  })
})

describe('다시 열기·완료', () => {
  test('reopen — replyCycle+1·게이트 초기화·NEEDS_REPLY, 이전 PENDING action 거절', async () => {
    setPending(['a-prev'])
    decide.mockResolvedValue(rejected)
    const r = await reopenConversation('s1', 'c1', 'u1')
    expect(r).toEqual({ ok: true })
    expect(p.inquiryConversation.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: 'c1',
        spaceId: 's1',
        status: { in: ['REPLIED', 'RESOLVED_NO_REPLY'] },
        rawPurgedAt: null,
      }),
      data: {
        replyCycle: { increment: 1 },
        sendState: 'IDLE',
        sendLockActionId: null,
        status: 'NEEDS_REPLY',
        closedAt: null,
        lastHandledAt: expect.any(Date), // 다시 연 시점이 새 보관 기준일
      },
    })
    expect(decide).toHaveBeenCalledWith('u1', 'a-prev', 'reject')
  })

  test('reopen — 조건 불일치(0건)는 409, 거절 호출 없음', async () => {
    p.inquiryConversation.updateMany.mockResolvedValue({ count: 0 })
    const r = await reopenConversation('s1', 'c1', 'u1')
    expect(r.ok).toBe(false)
    expect(decide).not.toHaveBeenCalled()
  })

  test('reopen — 파기된 문의는 사람 문구로 거부', async () => {
    p.inquiryConversation.updateMany.mockResolvedValue({ count: 0 })
    p.inquiryConversation.findFirst.mockResolvedValue({ rawPurgedAt: new Date() })
    const r = await reopenConversation('s1', 'c1', 'u1')
    expect(r).toEqual({
      ok: false,
      status: 409,
      message: '원문이 파기된 문의는 다시 열 수 없습니다',
    })
    expect(decide).not.toHaveBeenCalled()
  })

  test('resolve — SENDING/UNKNOWN 거부, 거절 실패 시 409', async () => {
    setConv({ sendState: 'UNKNOWN' })
    expect((await resolveWithoutReply('s1', 'c1', 'u1', '전화로 처리')).ok).toBe(false)
    setConv()
    setPending(['a1'])
    decide.mockResolvedValue(conflict)
    const r = await resolveWithoutReply('s1', 'c1', 'u1', '전화로 처리')
    expect(r).toEqual({ ok: false, status: 409, message: SLACK_ALREADY_APPROVED })
    expect(p.inquiryConversation.updateMany).not.toHaveBeenCalled()
  })

  test('resolve — 성공 시 RESOLVED_NO_REPLY·메모·lastHandledAt', async () => {
    const r = await resolveWithoutReply('s1', 'c1', 'u1', '전화로 처리')
    expect(r).toEqual({ ok: true })
    const data = p.inquiryConversation.updateMany.mock.calls[0]![0].data
    expect(data.status).toBe('RESOLVED_NO_REPLY')
    expect(data.resolvedNote).toBe('전화로 처리')
    expect(data.lastHandledAt).toBeInstanceOf(Date)
    expect(data.closedAt).toBeInstanceOf(Date)
  })
})

describe('보류·해제', () => {
  const holdRow = (over = {}) =>
    p.$queryRaw.mockResolvedValue([{ status: 'DRAFT_READY', sendState: 'IDLE', ...over }])

  test('holdConversation — 커밋 뒤 PENDING 거절이 throw 해도 보류는 성공으로 돌려준다', async () => {
    holdRow()
    p.inquiryMessage.findMany.mockRejectedValue(new Error('slack down'))
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    await expect(holdConversation('s1', 'c1', 'u1', '이유')).resolves.toEqual({ ok: true })
    expect(p.inquiryConversation.update.mock.calls[0]![0].data.status).toBe('ON_HOLD')
    expect(JSON.stringify(spy.mock.calls)).toContain('c1')
    spy.mockRestore()
  })

  test('holdConversation — 같은 트랜잭션에서 FOR UPDATE 조회 후 update, 커밋 뒤 PENDING 거절', async () => {
    holdRow()
    setPending(['a-old'])
    decide.mockResolvedValue(rejected)
    const r = await holdConversation('s1', 'c1', 'u1', '결제 내역 확인 대기')
    expect(r).toEqual({ ok: true })
    expect(p.$transaction).toHaveBeenCalledTimes(1)
    const sql = (p.$queryRaw.mock.calls[0]![0] as string[]).join('?')
    expect(sql).toContain('FOR UPDATE')
    const upd = p.inquiryConversation.update.mock.calls[0]![0]
    expect(upd.where).toEqual({ id: 'c1' })
    expect(upd.data).toEqual({
      status: 'ON_HOLD',
      holdReason: '결제 내역 확인 대기',
      heldAt: expect.any(Date),
      replyCycle: { increment: 1 },
    })
    expect('lastHandledAt' in upd.data).toBe(false)
    expect(decide).toHaveBeenCalledWith('u1', 'a-old', 'reject')
    expect(p.inquiryConversation.update.mock.invocationCallOrder[0]).toBeLessThan(
      decide.mock.invocationCallOrder[0]!
    )
  })

  test.each([
    ['REPLIED', 'IDLE'],
    ['DRAFT_READY', 'SENDING'],
    ['ON_HOLD', 'IDLE'],
  ])('holdConversation — %s·%s 는 409, update·거절 없음', async (status, sendState) => {
    holdRow({ status, sendState })
    const r = await holdConversation('s1', 'c1', 'u1', '이유')
    expect(r).toEqual({ ok: false, status: 409, message: '보류할 수 없는 상태입니다' })
    expect(p.inquiryConversation.update).not.toHaveBeenCalled()
    expect(decide).not.toHaveBeenCalled()
  })

  test('holdConversation — 원문이 파기된 문의는 409', async () => {
    holdRow({ rawPurgedAt: new Date() })
    expect(await holdConversation('s1', 'c1', 'u1', '이유')).toEqual({
      ok: false,
      status: 409,
      message: '보류할 수 없는 상태입니다',
    })
    expect(p.inquiryConversation.update).not.toHaveBeenCalled()
  })

  test('holdConversation — 없는 문의는 404', async () => {
    p.$queryRaw.mockResolvedValue([])
    expect(await holdConversation('s1', 'c1', 'u1', '이유')).toMatchObject({
      ok: false,
      status: 404,
    })
  })

  test('unholdConversation — ON_HOLD 만 NEEDS_REPLY 로, 보류 필드 비움', async () => {
    expect(await unholdConversation('s1', 'c1')).toEqual({ ok: true })
    expect(p.inquiryConversation.updateMany).toHaveBeenCalledWith({
      where: { id: 'c1', spaceId: 's1', status: 'ON_HOLD' },
      data: { status: 'NEEDS_REPLY', holdReason: null, heldAt: null },
    })
  })
  test('unholdConversation — 0건이면 409', async () => {
    p.inquiryConversation.updateMany.mockResolvedValue({ count: 0 })
    expect(await unholdConversation('s1', 'c1')).toEqual({
      ok: false,
      status: 409,
      message: '보류 중인 문의가 아닙니다',
    })
  })

  test('resolveWithoutReply — ON_HOLD 허용, 보류 필드 null', async () => {
    setConv({ status: 'ON_HOLD' })
    decide.mockResolvedValue(rejected)
    const r = await resolveWithoutReply('s1', 'c1', 'u1', '메모')
    expect(r).toEqual({ ok: true })
    const call = p.inquiryConversation.updateMany.mock.calls.at(-1)![0]
    expect(call.where.status.in).toContain('ON_HOLD')
    expect(call.data).toMatchObject({ holdReason: null, heldAt: null })
  })

  test('recoverUnknownSend MARK_SENT — 보류 필드 null', async () => {
    p.inquiryConversation.findFirst.mockResolvedValue({
      replyCycle: 1,
      sendState: 'UNKNOWN',
      sendLockActionId: 'a1',
      sendAttemptAt: new Date(),
    })
    const r = await recoverUnknownSend('s1', 'c1', 'u1', {
      resolution: 'MARK_SENT',
      actionId: 'a1',
    })
    expect(r).toEqual({ ok: true })
    expect(p.inquiryConversation.updateMany.mock.calls[0]![0].data).toMatchObject({
      status: 'REPLIED',
      holdReason: null,
      heldAt: null,
    })
  })

  test('sendWebReply — ON_HOLD 에서도 진행, 초안 tx 는 NEEDS_REPLY 만 DRAFT_READY 로', async () => {
    setConv({ status: 'ON_HOLD' })
    propose.mockResolvedValue({ actionId: 'a-new' })
    decide.mockResolvedValueOnce({ status: 200, outcome: { ok: true, status: 'EXECUTED' } })
    const r = await sendWebReply('s1', 'c1', 'u1', '답장 본문')
    expect(r).toMatchObject({ ok: true, outcome: 'SENT' })
    expect(p.inquiryConversation.updateMany.mock.calls[1]![0]).toEqual({
      where: { id: 'c1', status: 'NEEDS_REPLY' },
      data: { status: 'DRAFT_READY' },
    })
  })
})

describe('내부 메모 원문 파기 경계', () => {
  test('파기된 문의에는 메모를 다시 저장할 수 없다', async () => {
    setConv({ rawPurgedAt: new Date() })
    p.inquiryConversation.updateMany.mockImplementation(async ({ where }) => ({
      count: where.rawPurgedAt === null ? 0 : 1,
    }))
    expect(await setInternalMemo('s1', 'c1', '새 개인정보')).toMatchObject({
      ok: false,
      status: 409,
    })
  })
  test('파기되지 않은 문의는 메모를 저장한다', async () => {
    expect(await setInternalMemo('s1', 'c1', '확인 예정')).toEqual({ ok: true })
  })
  test('없는 문의는 404', async () => {
    p.inquiryConversation.updateMany.mockResolvedValue({ count: 0 })
    p.inquiryConversation.findFirst.mockResolvedValue(null)
    expect(await setInternalMemo('s1', 'missing', '확인 예정')).toMatchObject({
      ok: false,
      status: 404,
    })
  })
})
