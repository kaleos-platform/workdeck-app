/** @jest-environment node */
// 결과 불명(UNKNOWN) 복구 — 조건부 갱신·RELEASE 30분 규칙·늦은 성공과의 경합.
type Conv = {
  id: string
  spaceId: string
  replyCycle: number
  sendState: string
  sendLockActionId: string | null
  sendAttemptAt: Date | null
  status: string
}
type Msg = {
  id: string
  conversationId: string
  pendingActionId: string
  direction: string
  sentMessageId: string | null
  aiMeta: Record<string, unknown>
}
const st: { conv: Conv; msg: Msg; deliveryStatus: string | null } = {
  conv: {} as Conv,
  msg: {} as Msg,
  deliveryStatus: null,
}

const matches = (where: Record<string, unknown>, row: Record<string, unknown>) =>
  Object.entries(where).every(([k, v]) => {
    const inList = (v as { in?: unknown[] } | null)?.in
    return Array.isArray(inList) ? inList.includes(row[k]) : row[k] === v
  })

const p: Record<string, unknown> = {
  inquiryConversation: {
    findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
      matches(where, st.conv) ? { ...st.conv } : null
    ),
    updateMany: jest.fn(
      async ({
        where,
        data,
      }: {
        where: Record<string, unknown>
        data: Record<string, unknown>
      }) => {
        const hit = matches(where, st.conv)
        if (hit) Object.assign(st.conv, data)
        return { count: hit ? 1 : 0 }
      }
    ),
  },
  inquiryMessage: {
    findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
      matches(where, st.msg) ? { id: st.msg.id, aiMeta: st.msg.aiMeta } : null
    ),
    update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
      Object.assign(st.msg, data)
      return {}
    }),
  },
  // 워크덱 기본 발송 원장 — SENDING 행이 이 action 의 초안에 연결돼 있으면 RELEASE 를 막는다
  inquiryReplyDelivery: {
    findFirst: jest.fn(async ({ where }: { where: { status: { in: string[] } } }) =>
      st.deliveryStatus && where.status.in.includes(st.deliveryStatus)
        ? { status: st.deliveryStatus }
        : null
    ),
  },
  $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => fn(p)),
}
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return p
  },
}))
jest.mock('@/lib/agent/actions/decide', () => ({ decideAction: jest.fn() }))
jest.mock('../reply', () => ({ proposeInquiryReply: jest.fn() }))
jest.mock('../brand-setting', () => ({ loadBrandSetting: jest.fn() }))

import { SEND_RELEASE_WAIT_MS, recoverUnknownSend } from '../conversation-ops'

const MIN = 60 * 1000
beforeEach(() => {
  st.deliveryStatus = null
  st.conv = {
    id: 'c1',
    spaceId: 'sp1',
    replyCycle: 0,
    sendState: 'UNKNOWN',
    sendLockActionId: 'a1',
    sendAttemptAt: new Date(Date.now() - 31 * MIN),
    status: 'DRAFT_READY',
  }
  st.msg = {
    id: 'm1',
    conversationId: 'c1',
    pendingActionId: 'a1',
    direction: 'OUTBOUND_DRAFT',
    sentMessageId: null,
    aiMeta: { missingInfo: [] },
  }
})

const recover = (resolution: 'MARK_SENT' | 'RELEASE', actionId = 'a1') =>
  recoverUnknownSend('sp1', 'c1', 'u1', { resolution, actionId })

describe('MARK_SENT', () => {
  it('즉시 가능 — SENT·REPLIED, 초안 OUTBOUND_SENT(sentMessageId null)·recovery 기록 병합', async () => {
    st.conv.sendAttemptAt = new Date() // 방금 시도해도 허용
    await expect(recover('MARK_SENT')).resolves.toEqual({ ok: true })
    expect(st.conv).toMatchObject({ sendState: 'SENT', status: 'REPLIED', sendLockActionId: 'a1' })
    expect(st.conv).toHaveProperty('repliedAt')
    expect(st.conv).toHaveProperty('closedAt')
    expect(st.msg).toMatchObject({ direction: 'OUTBOUND_SENT', sentMessageId: null })
    expect(st.msg.aiMeta).toMatchObject({
      missingInfo: [],
      recovery: { by: 'u1', resolution: 'MARK_SENT' },
    })
  })

  it('늦은 성공이 먼저 남긴 접수 id 가 있으면 sentMessageId 로 승격', async () => {
    st.msg.aiMeta = { lateSentMessageId: 'g-late' }
    await recover('MARK_SENT')
    expect(st.msg.sentMessageId).toBe('g-late')
  })
})

describe('RELEASE', () => {
  it('30분 전에는 거부 — 상태 불변', async () => {
    st.conv.sendAttemptAt = new Date(Date.now() - (SEND_RELEASE_WAIT_MS - 5 * MIN))
    const r = await recover('RELEASE')
    expect(r).toMatchObject({ ok: false, status: 409 })
    expect(st.conv).toMatchObject({ sendState: 'UNKNOWN', sendLockActionId: 'a1' })
  })

  it('30분 뒤 — IDLE·락 해제, 상태·초안 방향 유지', async () => {
    await expect(recover('RELEASE')).resolves.toEqual({ ok: true })
    expect(st.conv).toMatchObject({
      sendState: 'IDLE',
      sendLockActionId: null,
      status: 'DRAFT_READY',
    })
    expect(st.msg.direction).toBe('OUTBOUND_DRAFT')
    expect(st.msg.aiMeta).toMatchObject({ recovery: { resolution: 'RELEASE' } })
  })

  it('sendAttemptAt 이 없으면 대기 시간을 알 수 없어 거부', async () => {
    st.conv.sendAttemptAt = null
    expect(await recover('RELEASE')).toMatchObject({ ok: false, status: 409 })
  })
})

describe('RELEASE — 워크덱 기본 발송', () => {
  it('delivery 가 SENDING(자동 확인 중)이면 30분이 지나도 거부 — 새 초안은 새 키라 중복을 못 막는다', async () => {
    st.deliveryStatus = 'SENDING'
    const r = await recover('RELEASE')
    expect(r).toMatchObject({
      ok: false,
      status: 409,
      message: expect.stringContaining('자동으로 확인'),
    })
    expect(st.conv).toMatchObject({ sendState: 'UNKNOWN', sendLockActionId: 'a1' })
    expect(st.msg.direction).toBe('OUTBOUND_DRAFT')
  })

  it.each(['SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED'])(
    'delivery 가 %s(이미 나감, 성공 기록만 못 남김)이면 RELEASE 거부 — 중복 발송 방지',
    async (status) => {
      st.deliveryStatus = status
      const r = await recover('RELEASE')
      expect(r).toMatchObject({
        ok: false,
        status: 409,
        message: expect.stringContaining('이미 발송'),
      })
      expect(st.conv).toMatchObject({ sendState: 'UNKNOWN', sendLockActionId: 'a1' })
    }
  )

  it('delivery 가 FAILED_UNKNOWN 이면 RELEASE 거부(운영 확인 필요)', async () => {
    st.deliveryStatus = 'FAILED_UNKNOWN'
    expect(await recover('RELEASE')).toMatchObject({
      ok: false,
      status: 409,
      message: expect.stringContaining('운영 확인'),
    })
  })

  it('delivery 가 없거나 FAILED(확정 실패)면 기존 규칙대로 허용', async () => {
    st.deliveryStatus = 'FAILED'
    await expect(recover('RELEASE')).resolves.toEqual({ ok: true })
  })

  it('MARK_SENT 는 SENDING 중에도 가능(사람이 직접 확인한 경우)', async () => {
    st.deliveryStatus = 'SENDING'
    await expect(recover('MARK_SENT')).resolves.toEqual({ ok: true })
  })
})

describe('조건 불일치 → 거부(409)', () => {
  it.each([
    ['화면이 본 actionId 와 다름', () => ({ actionId: 'a-other' }), undefined],
    ['UNKNOWN 이 아님(이미 복구됨)', () => ({}), { sendState: 'SENT' }],
    ['이미 IDLE', () => ({}), { sendState: 'IDLE', sendLockActionId: null }],
  ])('%s', async (_n, args, change) => {
    if (change) Object.assign(st.conv, change)
    const r = await recover('MARK_SENT', (args() as { actionId?: string }).actionId)
    expect(r).toMatchObject({ ok: false, status: 409 })
    expect(st.msg.direction).toBe('OUTBOUND_DRAFT')
  })

  it('다른 Space·없는 문의는 404', async () => {
    expect(
      await recoverUnknownSend('sp-other', 'c1', 'u1', { resolution: 'MARK_SENT', actionId: 'a1' })
    ).toMatchObject({
      ok: false,
      status: 404,
    })
  })

  it('두 번 연속 복구 — 두 번째는 거부(조건부 갱신)', async () => {
    await recover('MARK_SENT')
    expect(await recover('MARK_SENT')).toMatchObject({ ok: false, status: 409 })
    expect(await recover('RELEASE')).toMatchObject({ ok: false, status: 409 })
  })

  it('조회 뒤 다른 처리가 먼저 끝난 경합(updateMany 0건)도 거부', async () => {
    const conv = p.inquiryConversation as { updateMany: jest.Mock }
    conv.updateMany.mockResolvedValueOnce({ count: 0 })
    expect(await recover('MARK_SENT')).toMatchObject({ ok: false, status: 409 })
    expect(st.msg.direction).toBe('OUTBOUND_DRAFT')
  })
})
