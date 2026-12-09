/** @jest-environment node */
// Resend 웹훅 이벤트 — 원장 저장·순서 역전·중복·앞으로만 가는 상태 전이·자동 중지(경계·1회 알림).
type Delivery = {
  id: string
  spaceId: string
  providerId: string | null
  status: string
  createdAt: Date
}
type Ev = {
  id: string
  svixId: string
  emailId: string
  type: string
  occurredAt: Date
  processedAt: Date | null
}
const st: {
  deliveries: Delivery[]
  events: Ev[]
  suspendedUntil: Date | null
  hasSettings: boolean
} = { deliveries: [], events: [], suspendedUntil: null, hasSettings: true }

const inCond = (c: unknown, v: string) =>
  typeof c === 'string' ? c === v : ((c as { in?: string[] }).in ?? []).includes(v)

const p = {
  resendWebhookEvent: {
    create: jest.fn(async ({ data }: { data: Omit<Ev, 'id' | 'processedAt'> }) => {
      if (st.events.some((e) => e.svixId === data.svixId))
        throw Object.assign(new Error('dup'), { code: 'P2002' })
      const ev = { ...data, id: `e${st.events.length + 1}`, processedAt: null }
      st.events.push(ev)
      return ev
    }),
    findUnique: jest.fn(
      async ({ where }: { where: { svixId: string } }) =>
        st.events.find((e) => e.svixId === where.svixId) ?? null
    ),
    findMany: jest.fn(async ({ where }: { where: { emailId: string } }) =>
      st.events
        .filter((e) => e.emailId === where.emailId && !e.processedAt)
        .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())
    ),
    update: jest.fn(async ({ where, data }: { where: { id: string }; data: Partial<Ev> }) => {
      Object.assign(st.events.find((e) => e.id === where.id)!, data)
      return {}
    }),
  },
  inquiryReplyDelivery: {
    findUnique: jest.fn(
      async ({ where }: { where: { providerId: string } }) =>
        st.deliveries.find((d) => d.providerId === where.providerId) ?? null
    ),
    updateMany: jest.fn(
      async ({
        where,
        data,
      }: {
        where: { id: string; status: unknown }
        data: { status: string }
      }) => {
        const row = st.deliveries.find((d) => d.id === where.id && inCond(where.status, d.status))
        if (row) row.status = data.status
        return { count: row ? 1 : 0 }
      }
    ),
    groupBy: jest.fn(async () => {
      const g = new Map<string, number>()
      for (const d of st.deliveries)
        if (['SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED'].includes(d.status))
          g.set(d.status, (g.get(d.status) ?? 0) + 1)
      return [...g].map(([status, n]) => ({ status, _count: { _all: n } }))
    }),
  },
  inquirySettings: {
    createMany: jest.fn(async () => ({ count: 0 })),
    updateMany: jest.fn(async ({ data }: { data: { workdeckSendSuspendedUntil: Date } }) => {
      const now = Date.now()
      if (st.suspendedUntil && st.suspendedUntil.getTime() >= now) return { count: 0 }
      st.suspendedUntil = data.workdeckSendSuspendedUntil
      return { count: 1 }
    }),
  },
  space: { findUnique: jest.fn(async () => ({ name: '미닝랩' })) },
}
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return p
  },
}))
const notify = jest.fn(async (..._a: unknown[]) => true)
jest.mock('@/lib/slack/send-notification', () => ({
  sendSystemNotification: (...a: unknown[]) => notify(...a),
}))

import { ingestResendEvent, reconcileEvents, shouldSuspend } from '../workdeck-events'

const TAGS = { kind: 'inquiry_reply' }
const ev = (svixId: string, type: string, emailId = 'em1', at = Date.now()) => ({
  svixId,
  type,
  emailId,
  occurredAt: new Date(at),
  tags: TAGS as Record<string, string> | null,
})
const del = (i: number, status: string, providerId: string | null = `em${i}`): Delivery => ({
  id: `d${i}`,
  spaceId: 'sp1',
  providerId,
  status,
  createdAt: new Date(),
})

beforeEach(() => {
  jest.clearAllMocks()
  st.deliveries = []
  st.events = []
  st.suspendedUntil = null
})

describe('shouldSuspend 경계', () => {
  it.each([
    [{ total: 10, bounced: 0, complained: 1 }, false],
    [{ total: 10, bounced: 0, complained: 2 }, true],
    [{ total: 100, bounced: 4, complained: 0 }, false], // 건수 미달(4/100)
    [{ total: 100, bounced: 5, complained: 0 }, true], // 5건·5%
    [{ total: 101, bounced: 5, complained: 0 }, false], // 5건·4.95%
    [{ total: 100, bounced: 4, complained: 0 }, false],
    [{ total: 50, bounced: 4, complained: 0 }, false], // 8% 지만 4건
    [{ total: 102, bounced: 5, complained: 0 }, false], // 4.9%
  ])('%j → %s', (c, want) => expect(shouldSuspend(c)).toBe(want))
})

describe('ingestResendEvent', () => {
  it('kind=inquiry_reply 태그가 없으면 저장하지 않는다', async () => {
    expect(await ingestResendEvent({ ...ev('s1', 'email.bounced'), tags: null })).toBe('ignored')
    expect(await ingestResendEvent({ ...ev('s2', 'email.bounced'), tags: { kind: 'auth' } })).toBe(
      'ignored'
    )
    expect(st.events).toHaveLength(0)
  })
  it('관심 없는 이벤트 타입은 저장하지 않는다', async () => {
    expect(await ingestResendEvent(ev('s1', 'email.sent'))).toBe('ignored')
    expect(st.events).toHaveLength(0)
  })
  it('발송 응답보다 먼저 온 이벤트: 미처리로 저장 → providerId 저장 뒤 reconcile 이 반영', async () => {
    expect(await ingestResendEvent(ev('s1', 'email.delivered'))).toBe('pending')
    expect(st.events[0].processedAt).toBeNull()
    st.deliveries.push(del(1, 'SENT', 'em1')) // 발송 성공으로 providerId 저장
    await reconcileEvents('em1')
    expect(st.deliveries[0].status).toBe('DELIVERED')
    expect(st.events[0].processedAt).not.toBeNull()
  })
  it('일시 반송(bounce.type=Temporary)은 반송으로 세지 않는다 — 저장·상태 변경·중지 평가 없음', async () => {
    st.deliveries.push(del(1, 'SENT'))
    expect(await ingestResendEvent({ ...ev('s1', 'email.bounced'), bounceType: 'Temporary' })).toBe(
      'ignored'
    )
    expect(st.events).toHaveLength(0)
    expect(st.deliveries[0].status).toBe('SENT')
    // 영구 반송은 그대로 반영
    expect(await ingestResendEvent({ ...ev('s2', 'email.bounced'), bounceType: 'Permanent' })).toBe(
      'applied'
    )
    expect(st.deliveries[0].status).toBe('BOUNCED')
  })
  it('같은 svix-id 중복은 한 번만 반영', async () => {
    st.deliveries.push(del(1, 'SENT'))
    expect(await ingestResendEvent(ev('s1', 'email.delivered'))).toBe('applied')
    expect(await ingestResendEvent(ev('s1', 'email.delivered'))).toBe('duplicate')
    expect(st.events).toHaveLength(1)
  })
  it('반영 중 실패해 미처리로 남은 같은 svix-id 재전달은 이어서 처리', async () => {
    await ingestResendEvent(ev('s1', 'email.delivered')) // delivery 없음 → pending
    st.deliveries.push(del(1, 'SENT'))
    expect(await ingestResendEvent(ev('s1', 'email.delivered'))).toBe('applied')
    expect(st.deliveries[0].status).toBe('DELIVERED')
  })
  it('BOUNCED 뒤에 DELIVERED 가 늦게 와도 덮어쓰지 않는다(역순)', async () => {
    st.deliveries.push(del(1, 'SENT'))
    await ingestResendEvent(ev('s1', 'email.bounced'))
    await ingestResendEvent(ev('s2', 'email.delivered'))
    expect(st.deliveries[0].status).toBe('BOUNCED')
  })
  it('COMPLAINED 는 DELIVERED·BOUNCED 위로 가고 되돌아가지 않는다', async () => {
    st.deliveries.push(del(1, 'DELIVERED'))
    await ingestResendEvent(ev('s1', 'email.complained'))
    await ingestResendEvent(ev('s2', 'email.bounced'))
    expect(st.deliveries[0].status).toBe('COMPLAINED')
  })
})

describe('자동 중지', () => {
  it('스팸 신고 2건째에 중지 — 알림 1회', async () => {
    st.deliveries.push(del(1, 'DELIVERED'), del(2, 'DELIVERED'))
    await ingestResendEvent(ev('s1', 'email.complained', 'em1'))
    expect(st.suspendedUntil).toBeNull()
    await ingestResendEvent(ev('s2', 'email.complained', 'em2'))
    expect(st.suspendedUntil).not.toBeNull()
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify.mock.calls[0][0]).toMatchObject({ text: expect.stringContaining('미닝랩') })
  })
  it('이미 중지된 Space 는 조건을 계속 채워도 기한 연장·재알림 없음', async () => {
    for (let i = 1; i <= 3; i++) st.deliveries.push(del(i, 'DELIVERED'))
    await ingestResendEvent(ev('s1', 'email.complained', 'em1'))
    await ingestResendEvent(ev('s2', 'email.complained', 'em2'))
    const until = st.suspendedUntil
    await ingestResendEvent(ev('s3', 'email.complained', 'em3'))
    expect(st.suspendedUntil).toBe(until)
    expect(notify).toHaveBeenCalledTimes(1)
  })
  it('반송 4건(100통 중)은 중지하지 않고 5건째에 중지', async () => {
    for (let i = 1; i <= 100; i++) st.deliveries.push(del(i, 'SENT'))
    for (let i = 1; i <= 4; i++) await ingestResendEvent(ev(`b${i}`, 'email.bounced', `em${i}`))
    expect(st.suspendedUntil).toBeNull()
    await ingestResendEvent(ev('b5', 'email.bounced', 'em5'))
    expect(st.suspendedUntil).not.toBeNull()
    expect(notify).toHaveBeenCalledTimes(1)
  })
  it('같은 신고 이벤트가 중복 전달돼도 알림은 한 번', async () => {
    st.deliveries.push(del(1, 'DELIVERED'), del(2, 'DELIVERED'))
    await ingestResendEvent(ev('s1', 'email.complained', 'em1'))
    await ingestResendEvent(ev('s2', 'email.complained', 'em2'))
    await ingestResendEvent(ev('s2', 'email.complained', 'em2'))
    expect(notify).toHaveBeenCalledTimes(1)
  })
})
