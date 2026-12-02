/** @jest-environment node */
import { NextResponse } from 'next/server'
import { POST } from '../route'
import { POST as RESOLVE } from '../[replyId]/resolve/route'
import { requireAdminPermission, writeAuditLog } from '@/lib/admin/auth'
import { sendEmail } from '@/lib/email/send'

jest.mock('server-only', () => ({}))
jest.mock('@/lib/admin/auth', () => ({
  requireAdminPermission: jest.fn(),
  writeAuditLog: jest.fn(),
}))
jest.mock('@/lib/email/send', () => ({
  sendEmail: jest.fn(),
  formatFrom: (n: string) => `"${n}" <noreply@workdeck.work>`,
}))

type Row = Record<string, unknown> & { id: string }
const db = {
  feedback: {} as Record<string, unknown>,
  replies: [] as Row[],
}

const match = (row: Row, where: Record<string, unknown>): boolean =>
  Object.entries(where).every(([k, v]) => {
    if (k === 'OR') return (v as Record<string, unknown>[]).some((w) => match(row, w))
    if (v && typeof v === 'object' && 'in' in v) return (v.in as unknown[]).includes(row[k])
    if (v && typeof v === 'object' && 'lt' in v) return (row[k] as Date) < (v.lt as Date)
    return row[k] === v
  })

jest.mock('@/lib/prisma', () => {
  let n = 0
  const replyApi = {
    findUnique: async ({ where }: { where: Record<string, unknown> }) =>
      db.replies.find((r) => match(r, where)) ?? null,
    findFirst: async ({ where }: { where: Record<string, unknown> }) =>
      db.replies.find((r) => match(r, where)) ?? null,
    create: async ({ data }: { data: Record<string, unknown> }) => {
      const row = {
        status: 'SENDING',
        attempt: 1,
        errorCode: null,
        sentAt: null,
        attemptAt: new Date(),
        createdAt: new Date(),
        ...data,
        id: `r${++n}`,
      } as Row
      db.replies.push(row)
      return { ...row }
    },
    updateMany: async ({
      where,
      data,
    }: {
      where: Record<string, unknown>
      data: Record<string, unknown>
    }) => {
      const hits = db.replies.filter((r) => match(r, where))
      hits.forEach((r) => Object.assign(r, data))
      return { count: hits.length }
    },
  }
  const p = {
    $queryRaw: jest.fn(),
    userFeedback: {
      findUnique: async () => db.feedback,
      update: async ({ data }: { data: Record<string, unknown> }) =>
        Object.assign(db.feedback, data),
    },
    userFeedbackReply: new Proxy(replyApi, {
      // findUnique 는 호출마다 복사본을 돌려준다(행 객체 공유로 인한 오탐 방지)
      get: (t, k: keyof typeof replyApi) =>
        k === 'findUnique' || k === 'findFirst'
          ? async (a: never) => {
              const r = await t[k](a)
              return r ? { ...r } : r
            }
          : t[k],
    }),
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const snapshot = db.replies.map((r) => ({ ...r }))
      try {
        return await fn(p)
      } catch (e) {
        db.replies = snapshot // 롤백
        throw e
      }
    },
  }
  return { prisma: p }
})

const KEY1 = '11111111-1111-4111-8111-111111111111'
const KEY2 = '22222222-2222-4222-8222-222222222222'
const baseFeedback = () => ({
  id: 'fb1',
  type: 'FEATURE',
  body: '원문 의견',
  agentLabel: null,
  status: 'NEW',
  closedAt: null,
  createdAt: new Date('2026-12-01T00:00:00Z'),
  user: { email: 'Person@Example.com' },
})
const send = (over: Record<string, unknown> = {}, id = 'fb1') =>
  POST(
    new Request('https://admin.test/api/admin/feedback/fb1/replies', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientKey: KEY1,
        body: '답변입니다',
        markDone: false,
        expectedEmail: 'person@example.com',
        ...over,
      }),
    }),
    { params: Promise.resolve({ id }) }
  )
const resolve = (action: string, attempt: number, replyId = db.replies[0]?.id ?? 'none') =>
  RESOLVE(
    new Request('https://admin.test/x', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, attempt }),
    }),
    { params: Promise.resolve({ id: 'fb1', replyId }) }
  )
const status = async (res: Response) => ((await res.json()) as { reply: Row }).reply.status
const err = (code: number) => new Error(`resend ${code}`)
const reply = () => db.replies[0]
const auditActions = () => jest.mocked(writeAuditLog).mock.calls.map((c) => c[1])

beforeEach(() => {
  jest.resetAllMocks()
  db.feedback = baseFeedback()
  db.replies = []
  delete process.env.FEEDBACK_REPLY_TO
  delete process.env.LEAD_NOTIFY_TO
  jest.mocked(requireAdminPermission).mockResolvedValue({
    ok: true,
    user: { id: 'operator', email: 'ops@example.com', permissions: [] },
  })
  jest.mocked(writeAuditLog).mockResolvedValue(undefined)
  jest.mocked(sendEmail).mockResolvedValue(true)
})

describe('POST replies', () => {
  it('권한 없음 → 403, 아무것도 하지 않는다', async () => {
    jest.mocked(requireAdminPermission).mockResolvedValue({
      ok: false,
      reason: 'NOT_OPERATOR',
      response: NextResponse.json({}, { status: 403 }),
    })
    expect((await send()).status).toBe(403)
    expect(sendEmail).not.toHaveBeenCalled()
    expect(requireAdminPermission).toHaveBeenCalledWith('FEEDBACK')
  })

  it('정상 발송 → SENT, 스냅샷 주소·Reply-To·멱등키·감사 2건, 상태는 그대로', async () => {
    const res = await send()
    expect(res.status).toBe(200)
    expect(await status(res)).toBe('SENT')
    const sent = jest.mocked(sendEmail).mock.calls[0][0]
    expect(sent.to).toBe('person@example.com')
    expect(sent.replyTo).toBe('hello@workdeck.work')
    expect(sent.idempotencyKey).toBe(`feedback-reply/${reply().id}`)
    expect(auditActions()).toEqual(['userFeedback.replySend', 'userFeedback.replyResult'])
    expect(JSON.stringify(jest.mocked(writeAuditLog).mock.calls)).not.toMatch(/person@|답변입니다/)
    expect(db.feedback.status).toBe('NEW')
  })

  it('markDone 이면 SENT 와 같은 트랜잭션에서 DONE·closedAt 반영', async () => {
    await send({ markDone: true })
    expect(db.feedback.status).toBe('DONE')
    expect(db.feedback.closedAt).toBeInstanceOf(Date)
  })

  it('RESEND_API_KEY 없음(false) → FAILED mail_disabled, SENT 로 적지 않고 markDone 도 적용 안 함', async () => {
    jest.mocked(sendEmail).mockResolvedValue(false)
    const res = await send({ markDone: true })
    expect(await status(res)).toBe('FAILED')
    expect(reply().errorCode).toBe('mail_disabled')
    expect(db.feedback.status).toBe('NEW')
  })

  it('4xx → FAILED, 타임아웃·5xx·409 → UNKNOWN', async () => {
    jest.mocked(sendEmail).mockRejectedValueOnce(err(422))
    expect(await status(await send())).toBe('FAILED')
    expect(reply().errorCode).toBe('resend_422')

    db.replies = []
    jest.mocked(sendEmail).mockRejectedValueOnce(new DOMException('t', 'TimeoutError'))
    expect(await status(await send())).toBe('UNKNOWN')

    db.replies = []
    jest.mocked(sendEmail).mockRejectedValueOnce(err(503))
    expect(await status(await send())).toBe('UNKNOWN')

    db.replies = []
    jest.mocked(sendEmail).mockRejectedValueOnce(err(409))
    expect(await status(await send())).toBe('UNKNOWN')
    expect(reply().errorCode).toBe('resend_409')
  })

  it('같은 clientKey 2회 → 메일 1통', async () => {
    await send()
    const second = await send()
    expect(second.status).toBe(200)
    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect(db.replies).toHaveLength(1)
  })

  it('결과 불명이 있으면 새 답변 409 REPLY_PENDING', async () => {
    jest.mocked(sendEmail).mockRejectedValueOnce(err(500))
    await send()
    const res = await send({ clientKey: KEY2 })
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('REPLY_PENDING')
    expect(sendEmail).toHaveBeenCalledTimes(1)
  })

  it('에이전트 접수·이메일 없음 → 400 NO_RECIPIENT, 없는 의견 → 404', async () => {
    db.feedback = { ...baseFeedback(), agentLabel: '에밀리', user: null }
    const a = await send()
    expect(a.status).toBe(400)
    expect((await a.json()).code).toBe('NO_RECIPIENT')
    db.feedback = { ...baseFeedback(), user: null }
    expect((await send()).status).toBe(400)
    db.feedback = null as never
    expect((await send()).status).toBe(404)
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('expectedEmail 불일치 → 409 RECIPIENT_CHANGED, 발송 없음', async () => {
    const res = await send({ expectedEmail: 'other@example.com' })
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('RECIPIENT_CHANGED')
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('입력 검증: 빈 본문·5000자 초과·잘못된 키 → 400', async () => {
    expect((await send({ body: '   ' })).status).toBe(400)
    expect((await send({ body: 'a'.repeat(5001) })).status).toBe(400)
    expect((await send({ clientKey: 'x' })).status).toBe(400)
  })

  it('Reply-To 는 FEEDBACK_REPLY_TO → LEAD_NOTIFY_TO → 기본값 순', async () => {
    process.env.LEAD_NOTIFY_TO = 'lead@workdeck.work'
    await send()
    expect(jest.mocked(sendEmail).mock.calls[0][0].replyTo).toBe('lead@workdeck.work')
    db.replies = []
    process.env.FEEDBACK_REPLY_TO = 'fb@workdeck.work'
    await send()
    expect(jest.mocked(sendEmail).mock.calls[1][0].replyTo).toBe('fb@workdeck.work')
  })

  it('감사 쓰기 실패 → 메일 미발송, 행 롤백, 500', async () => {
    jest.mocked(writeAuditLog).mockRejectedValueOnce(new Error('audit down'))
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const res = await send()
    expect(res.status).toBe(500)
    expect(sendEmail).not.toHaveBeenCalled()
    expect(db.replies).toHaveLength(0)
  })
})

describe('POST resolve', () => {
  const makeUnknown = async () => {
    jest.mocked(sendEmail).mockRejectedValueOnce(err(500))
    await send()
    expect(reply().status).toBe('UNKNOWN')
  }

  it('retry → 같은 멱등키·스냅샷 주소·Reply-To 로 재발송(env·User.email 이 바뀌어도), attempt 2 SENT', async () => {
    process.env.FEEDBACK_REPLY_TO = 'old@workdeck.work'
    await makeUnknown()
    const key = jest.mocked(sendEmail).mock.calls[0][0].idempotencyKey
    process.env.FEEDBACK_REPLY_TO = 'new@workdeck.work'
    db.feedback = { ...baseFeedback(), user: { email: ' PERSON@example.com ' } } // 대소문자·공백만 다름
    const res = await resolve('retry', 1)
    expect(await status(res)).toBe('SENT')
    const second = jest.mocked(sendEmail).mock.calls[1][0]
    expect(second.idempotencyKey).toBe(key)
    expect(second.to).toBe('person@example.com')
    expect(second.replyTo).toBe('old@workdeck.work')
    expect(reply().attempt).toBe(2)
  })

  it.each([
    ['401', err(401)],
    ['429', err(429)],
    ['키 없음', false],
  ])('UNKNOWN 뒤 재시도가 %s 이어도 UNKNOWN 유지', async (_n, outcome) => {
    await makeUnknown()
    if (outcome === false) jest.mocked(sendEmail).mockResolvedValueOnce(false)
    else jest.mocked(sendEmail).mockRejectedValueOnce(outcome)
    expect(await status(await resolve('retry', 1))).toBe('UNKNOWN')
    expect(reply().status).toBe('UNKNOWN')
    // 새 답변(새 키)은 여전히 막힌다
    expect((await send({ clientKey: KEY2 })).status).toBe(409)
  })

  it('주소가 바뀐 뒤 재시도 → 409 RECIPIENT_CHANGED, 재발송 없음', async () => {
    await makeUnknown()
    db.feedback = { ...baseFeedback(), user: { email: 'new@example.com' } }
    const res = await resolve('retry', 1)
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('RECIPIENT_CHANGED')
    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect(reply().attempt).toBe(1)
  })

  it('23시간 지난 행은 재발송 거부(409), 수동 확정은 가능', async () => {
    await makeUnknown()
    reply().createdAt = new Date(Date.now() - 24 * 3_600_000)
    const res = await resolve('retry', 1)
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('RETRY_EXPIRED')
    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect(await status(await resolve('markFailed', 1))).toBe('FAILED')
  })

  it('attempt 불일치 → 409, 상태 변화 없음', async () => {
    await makeUnknown()
    const res = await resolve('markSent', 2)
    expect(res.status).toBe(409)
    expect(reply().status).toBe('UNKNOWN')
  })

  it('SENDING 은 2분 지나야 결과 불명으로 다룬다', async () => {
    jest.mocked(sendEmail).mockImplementation(() => new Promise(() => undefined))
    void send() // 결과를 기다리지 않는다
    await new Promise((r) => setTimeout(r, 20))
    expect(reply().status).toBe('SENDING')
    expect((await resolve('markSent', 1)).status).toBe(409)
    reply().attemptAt = new Date(Date.now() - 3 * 60_000)
    expect(await status(await resolve('markSent', 1))).toBe('SENT')
  })

  it('발송 중 행의 「안 보낸 것으로 처리」는 10분 지나야 허용(늦게 끝난 원래 시도가 보냈을 수 있음)', async () => {
    jest.mocked(sendEmail).mockImplementation(() => new Promise(() => undefined))
    void send()
    await new Promise((r) => setTimeout(r, 20))
    reply().attemptAt = new Date(Date.now() - 3 * 60_000)
    expect((await resolve('markFailed', 1)).status).toBe(409)
    expect(reply().status).toBe('SENDING')
    reply().attemptAt = new Date(Date.now() - 11 * 60_000)
    expect(await status(await resolve('markFailed', 1))).toBe('FAILED')
  })

  it('UNKNOWN → markSent: 행의 markDone 스냅샷대로 DONE·closedAt 반영, 감사 기록', async () => {
    jest.mocked(sendEmail).mockRejectedValueOnce(err(500))
    await send({ markDone: true })
    expect(db.feedback.status).toBe('NEW')
    expect(await status(await resolve('markSent', 1))).toBe('SENT')
    expect(db.feedback.status).toBe('DONE')
    expect(db.feedback.closedAt).toBeInstanceOf(Date)
    expect(auditActions()).toContain('userFeedback.replyResolve')
  })

  it('markDone=false 인 행을 markSent 해도 상태는 그대로', async () => {
    await makeUnknown()
    await resolve('markSent', 1)
    expect(db.feedback.status).toBe('NEW')
  })

  it('지연된 attempt 1 결과가 attempt 2 결과를 덮지 못한다', async () => {
    let finishFirst!: (e: Error) => void
    jest.mocked(sendEmail).mockImplementationOnce(
      () => new Promise((_, rej) => (finishFirst = rej)) // attempt 1: 아직 안 끝남
    )
    const first = send()
    await new Promise((r) => setTimeout(r, 20))
    reply().attemptAt = new Date(Date.now() - 3 * 60_000) // 결과 불명으로 간주
    jest.mocked(sendEmail).mockResolvedValueOnce(true)
    expect(await status(await resolve('retry', 1))).toBe('SENT')
    const sentAt = reply().sentAt

    finishFirst(err(500)) // 늦게 도착한 attempt 1 의 UNKNOWN
    await first
    expect(reply().status).toBe('SENT')
    expect(reply().attempt).toBe(2)
    expect(reply().sentAt).toBe(sentAt)
    // attempt 1 결과 감사는 남기지 않는다
    expect(auditActions().filter((a) => a === 'userFeedback.replyResult')).toHaveLength(1)
  })

  it('재시도 의도 감사 쓰기 실패 → 메일 미발송', async () => {
    await makeUnknown()
    jest.mocked(writeAuditLog).mockRejectedValueOnce(new Error('audit down'))
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    expect((await resolve('retry', 1)).status).toBe(500)
    expect(sendEmail).toHaveBeenCalledTimes(1)
  })
})
