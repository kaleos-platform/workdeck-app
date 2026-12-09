/** @jest-environment node */
// 워크덱 기본 발송 — 설정·회신 주소·중지·한도·멱등·분류·sweep 자동 확정.
import crypto from 'node:crypto'

type Delivery = {
  id: string
  spaceId: string
  messageId: string | null
  idempotencyKey: string
  requestSha256: string
  mailSnapshot: unknown
  providerId: string | null
  status: string
  createdAt: Date
}
const st: {
  deliveries: Delivery[]
  suspendedUntil: Date | null
  msg: Record<string, unknown> | null
  conv: Record<string, unknown>
  txCalls: number
  lockKeys: string[]
} = { deliveries: [], suspendedUntil: null, msg: null, conv: {}, txCalls: 0, lockKeys: [] }

const matchStatus = (cond: unknown, v: string) => {
  if (typeof cond === 'string') return cond === v
  const c = cond as { not?: string; in?: string[] }
  if (c.not !== undefined) return v !== c.not
  if (c.in) return c.in.includes(v)
  return true
}

const p: Record<string, unknown> = {
  inquiryMessage: { findFirst: jest.fn(async () => st.msg) },
  inquirySettings: {
    findUnique: jest.fn(async () => ({ workdeckSendSuspendedUntil: st.suspendedUntil })),
  },
  inquiryConversation: { updateMany: jest.fn(async () => ({ count: 1 })) },
  inquiryReplyDelivery: {
    count: jest.fn(
      async ({ where }: { where: { status: unknown; spaceId: string } }) =>
        st.deliveries.filter(
          (d) => d.spaceId === where.spaceId && matchStatus(where.status, d.status)
        ).length
    ),
    findUnique: jest.fn(
      async ({ where }: { where: { idempotencyKey: string } }) =>
        st.deliveries.find((d) => d.idempotencyKey === where.idempotencyKey) ?? null
    ),
    create: jest.fn(
      async ({ data }: { data: Omit<Delivery, 'id' | 'createdAt' | 'providerId'> }) => {
        const row = {
          ...data,
          id: `d${st.deliveries.length + 1}`,
          createdAt: new Date(),
          providerId: null,
        }
        st.deliveries.push(row)
        return { id: row.id }
      }
    ),
    updateMany: jest.fn(
      async ({
        where,
        data,
      }: {
        where: { id: string; status?: unknown }
        data: Partial<Delivery>
      }) => {
        const row = st.deliveries.find(
          (d) =>
            d.id === where.id && (where.status === undefined || matchStatus(where.status, d.status))
        )
        if (row) Object.assign(row, data)
        return { count: row ? 1 : 0 }
      }
    ),
    findMany: jest.fn(async ({ where }: { where: { OR?: unknown[]; messageId?: unknown } }) => {
      // sweep 의 두 조회를 모양으로 구분
      if ((where as { providerId?: unknown }).providerId)
        return st.deliveries.filter(
          (d) => ['SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED'].includes(d.status) && d.providerId
        )
      if (where.OR)
        return st.deliveries.filter(
          (d) => d.status === 'SENDING' && Date.now() - d.createdAt.getTime() > 23 * 3600_000
        )
      return st.deliveries.filter(
        (d) => d.status === 'SENDING' && d.messageId && Date.now() - d.createdAt.getTime() > 120_000
      )
    }),
  },
  $queryRaw: jest.fn(async (...a: unknown[]) => {
    st.lockKeys.push(String(a[1]))
    return []
  }),
  $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => {
    st.txCalls++
    return fn(p)
  }),
}
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return p
  },
}))
jest.mock('@/lib/inquiry/pii', () => ({
  decryptInquiryContact: jest.fn(() => ({ email: 'customer@example.com' })),
}))
const sendMock = jest.fn()
jest.mock('@/lib/email/send', () => ({
  ...jest.requireActual('@/lib/email/send'),
  sendEmailWithId: (...a: unknown[]) => sendMock(...a),
}))
const alertMock = jest.fn(async (..._a: unknown[]) => undefined)
const reconcileMock = jest.fn(async (..._a: unknown[]) => undefined)
jest.mock('@/lib/inquiry/workdeck-events', () => ({
  DELIVERY_TAG: { name: 'kind', value: 'inquiry_reply' },
  alertOps: (...a: unknown[]) => alertMock(...a),
  reconcileEvents: (...a: unknown[]) => reconcileMock(...a),
}))
const recordMock = jest.fn(async (..._a: unknown[]) => undefined)
jest.mock('@/lib/inquiry/reply-sent', () => ({
  recordReplySent: (...a: unknown[]) => recordMock(...a),
}))

import { InquirySendPreRequestError } from '../gmail-send'
import {
  classifyResendFailure,
  confirmWorkdeckSends,
  sendInquiryReplyViaWorkdeck,
} from '../workdeck-send'
import type { ReplyMailContext } from '../reply-mail'

const BODY = '안녕하세요. 답변드립니다.'
const FROM = 'reply@reply.workdeck.work'
const mail: ReplyMailContext = {
  identity: {
    name: '미닝랩',
    logoUrl: null,
    accentColor: null,
    contactEmail: 'cs@meaninglab.kr',
    contactPhone: null,
    homepageUrl: null,
    address: null,
    businessNumber: null,
    links: [],
  },
  footerNote: '',
  show: { logo: true, contact: true, links: true },
}
const input = (over: Record<string, unknown> = {}) => ({
  spaceId: 'sp1',
  conversationId: 'c1',
  messageId: 'm1',
  actionId: 'a1',
  fromAddress: FROM,
  bodySha256: crypto.createHash('sha256').update(BODY, 'utf8').digest('hex'),
  mail,
  ...over,
})
const preRequest = (msg?: string) =>
  expect.objectContaining({ name: 'InquirySendPreRequestError', ...(msg ? { message: msg } : {}) })

beforeEach(() => {
  jest.clearAllMocks()
  st.deliveries = []
  st.suspendedUntil = null
  st.txCalls = 0
  st.lockKeys = []
  st.conv = {}
  st.msg = {
    bodyText: BODY,
    conversationId: 'c1',
    pendingActionId: 'a1',
    conversation: {
      replyCycle: 0,
      rawPurgedAt: null,
      sendState: 'UNKNOWN',
      sendLockActionId: 'a1',
      brand: { name: '미닝랩' },
      space: { name: '워크덱' },
    },
  }
  process.env.INQUIRY_REPLY_FROM_ADDRESS = FROM
  process.env.RESEND_API_KEY = 're_test'
  process.env.INQUIRY_WORKDECK_SEND_SPACES = 'sp1'
  sendMock.mockResolvedValue({ ok: true, id: 'resend-1', replayed: false })
})
afterAll(() => {
  delete process.env.INQUIRY_REPLY_FROM_ADDRESS
  delete process.env.RESEND_API_KEY
  delete process.env.INQUIRY_WORKDECK_SEND_SPACES
})

describe('classifyResendFailure', () => {
  it.each([
    [422, null, 'PRE_REQUEST'],
    [400, null, 'PRE_REQUEST'],
    [401, null, 'PRE_REQUEST'],
    [409, 'invalid_idempotent_request', 'CONFLICT'],
    [409, 'concurrent_idempotent_requests', 'UNKNOWN'],
    [429, null, 'UNKNOWN'],
    [500, null, 'UNKNOWN'],
    [503, null, 'UNKNOWN'],
    [null, null, 'UNKNOWN'],
  ])('%s %s → %s', (status, code, want) => {
    expect(classifyResendFailure(status as number | null, code as string | null)).toBe(want)
  })
})

describe('설정 확인 — 켜지지 않으면 요청 전 실패', () => {
  it.each([
    ['INQUIRY_REPLY_FROM_ADDRESS 없음', () => delete process.env.INQUIRY_REPLY_FROM_ADDRESS],
    ['RESEND_API_KEY 없음', () => delete process.env.RESEND_API_KEY],
    [
      '허용 목록에 없는 Space(allowlist)',
      () => (process.env.INQUIRY_WORKDECK_SEND_SPACES = 'other'),
    ],
    ['허용 목록 비어 있음', () => delete process.env.INQUIRY_WORKDECK_SEND_SPACES],
  ])('%s', async (_n, mutate) => {
    mutate()
    await expect(sendInquiryReplyViaWorkdeck(input())).rejects.toEqual(
      preRequest('워크덱 기본 발송을 쓸 수 없습니다')
    )
    expect(sendMock).not.toHaveBeenCalled()
  })
  it('허용 목록 `*` 는 모든 Space', async () => {
    process.env.INQUIRY_WORKDECK_SEND_SPACES = '*'
    await expect(sendInquiryReplyViaWorkdeck(input())).resolves.toEqual({
      sentMessageId: 'resend-1',
    })
  })
  it('승인에 묶인 발신 주소와 env 가 다르면 거부', async () => {
    await expect(sendInquiryReplyViaWorkdeck(input({ fromAddress: 'x@y.z' }))).rejects.toEqual(
      preRequest()
    )
    expect(sendMock).not.toHaveBeenCalled()
  })
})

describe('회신 주소·본문 확인', () => {
  it('회신 주소(대표 이메일) 없음 → 막고 입력 안내', async () => {
    const noEmail = { ...mail, identity: { ...mail.identity, contactEmail: null } }
    await expect(sendInquiryReplyViaWorkdeck(input({ mail: noEmail }))).rejects.toEqual(
      preRequest('회사·브랜드에 대표 이메일을 입력해 주세요')
    )
    expect(sendMock).not.toHaveBeenCalled()
    expect(st.deliveries).toHaveLength(0)
  })
  it('본문 해시 불일치·원문 파기', async () => {
    await expect(
      sendInquiryReplyViaWorkdeck(input({ bodySha256: 'a'.repeat(64) }))
    ).rejects.toEqual(preRequest())
    ;(st.msg!.conversation as { rawPurgedAt: Date | null }).rawPurgedAt = new Date()
    await expect(sendInquiryReplyViaWorkdeck(input())).rejects.toEqual(
      preRequest('원문이 파기된 문의입니다')
    )
    expect(sendMock).not.toHaveBeenCalled()
  })
})

describe('발송 요청', () => {
  it('from·reply_to·멱등 키·태그·받는 사람 1명, SENT 기록', async () => {
    await expect(sendInquiryReplyViaWorkdeck(input())).resolves.toEqual({
      sentMessageId: 'resend-1',
    })
    const email = sendMock.mock.calls[0][0]
    expect(email).toMatchObject({
      from: `"미닝랩" <${FROM}>`,
      to: 'customer@example.com',
      replyTo: 'cs@meaninglab.kr',
      idempotencyKey: 'inquiry-reply/m1',
      tags: [{ name: 'kind', value: 'inquiry_reply' }],
    })
    expect(email.html).toContain(BODY)
    expect(st.deliveries[0]).toMatchObject({
      status: 'SENT',
      providerId: 'resend-1',
      spaceId: 'sp1',
    })
    expect(reconcileMock).toHaveBeenCalledWith('resend-1')
    expect(st.lockKeys[0]).toBe('inquiry-workdeck-send:sp1')
  })
})

describe('중지·한도', () => {
  it('자동 중지 중이면 막힘', async () => {
    st.suspendedUntil = new Date(Date.now() + 3600_000)
    await expect(sendInquiryReplyViaWorkdeck(input())).rejects.toEqual(preRequest())
    expect(sendMock).not.toHaveBeenCalled()
  })
  it('중지 기한이 지났으면 통과', async () => {
    st.suspendedUntil = new Date(Date.now() - 1000)
    await expect(sendInquiryReplyViaWorkdeck(input())).resolves.toBeDefined()
  })
  const fill = (n: number, status = 'SENT') => {
    for (let i = 0; i < n; i++)
      st.deliveries.push({
        id: `x${i}`,
        spaceId: 'sp1',
        messageId: null,
        idempotencyKey: `k${i}`,
        requestSha256: '',
        mailSnapshot: null,
        providerId: null,
        status,
        createdAt: new Date(),
      })
  }
  it('199통이면 통과, 200통째부터 막힘(Gmail 연결 안내)', async () => {
    fill(199)
    await expect(sendInquiryReplyViaWorkdeck(input())).resolves.toBeDefined()
    st.deliveries = []
    fill(200)
    await expect(sendInquiryReplyViaWorkdeck(input({ messageId: 'm2' }))).rejects.toEqual(
      expect.objectContaining({ message: expect.stringContaining('Gmail을 연결') })
    )
  })
  it('확정 실패(FAILED)는 한도에서 제외, 결과 불명(SENDING)은 포함', async () => {
    fill(200, 'FAILED')
    await expect(sendInquiryReplyViaWorkdeck(input())).resolves.toBeDefined()
    st.deliveries = []
    fill(200, 'SENDING')
    await expect(sendInquiryReplyViaWorkdeck(input({ messageId: 'm2' }))).rejects.toBeInstanceOf(
      InquirySendPreRequestError
    )
  })
  it('한도 확인과 기록은 같은 트랜잭션·Space 단위 advisory lock 아래서 한다', async () => {
    await sendInquiryReplyViaWorkdeck(input())
    expect(st.txCalls).toBe(1)
    expect(st.lockKeys).toEqual(['inquiry-workdeck-send:sp1'])
  })
})

describe('결과 분류', () => {
  it('422 → 요청 전 실패, 행 FAILED(한도 제외)', async () => {
    sendMock.mockResolvedValue({ ok: false, status: 422, code: 'validation_error' })
    await expect(sendInquiryReplyViaWorkdeck(input())).rejects.toBeInstanceOf(
      InquirySendPreRequestError
    )
    expect(st.deliveries[0].status).toBe('FAILED')
  })
  it.each([
    [500, null],
    [429, 'rate_limit_exceeded'],
    [409, 'concurrent_idempotent_requests'],
    [null, null],
  ])('%s %s → 결과 불명(일반 Error), 행은 SENDING 유지', async (status, code) => {
    sendMock.mockResolvedValue({ ok: false, status, code })
    const err = await sendInquiryReplyViaWorkdeck(input()).catch((e) => e)
    expect(err).toBeInstanceOf(Error)
    expect(err).not.toBeInstanceOf(InquirySendPreRequestError)
    expect(st.deliveries[0].status).toBe('SENDING')
  })
  it('409 invalid_idempotent_request → 확정 실패 + 운영 알림', async () => {
    sendMock.mockResolvedValue({ ok: false, status: 409, code: 'invalid_idempotent_request' })
    await expect(sendInquiryReplyViaWorkdeck(input())).rejects.toBeInstanceOf(
      InquirySendPreRequestError
    )
    expect(st.deliveries[0].status).toBe('FAILED')
    expect(alertMock).toHaveBeenCalledTimes(1)
  })
})

describe('멱등·FAILED 재사용', () => {
  it('같은 메시지 두 번째는 「이미 발송 중」 요청 전 실패(일반 예외 아님) — 요청도 안 나간다', async () => {
    sendMock.mockResolvedValue({ ok: false, status: 500, code: null })
    await sendInquiryReplyViaWorkdeck(input()).catch(() => undefined)
    sendMock.mockClear()
    await expect(sendInquiryReplyViaWorkdeck(input())).rejects.toEqual(
      preRequest('이미 발송 중이거나 발송된 답장입니다')
    )
    expect(sendMock).not.toHaveBeenCalled()
    expect(st.deliveries).toHaveLength(1)
  })
  it('SENT 인 행도 다시 보내지 않는다', async () => {
    await sendInquiryReplyViaWorkdeck(input())
    sendMock.mockClear()
    await expect(sendInquiryReplyViaWorkdeck(input())).rejects.toBeInstanceOf(
      InquirySendPreRequestError
    )
    expect(sendMock).not.toHaveBeenCalled()
  })
  it('422 뒤 설정을 고치면 같은 행을 재사용해 다시 보낸다(요청 본문 해시 갱신)', async () => {
    sendMock.mockResolvedValueOnce({ ok: false, status: 422, code: 'validation_error' })
    await sendInquiryReplyViaWorkdeck(input()).catch(() => undefined)
    const firstHash = st.deliveries[0].requestSha256
    const fixed = { ...mail, footerNote: '고친 안내' }
    await expect(sendInquiryReplyViaWorkdeck(input({ mail: fixed }))).resolves.toEqual({
      sentMessageId: 'resend-1',
    })
    expect(st.deliveries).toHaveLength(1)
    expect(st.deliveries[0]).toMatchObject({ status: 'SENT', providerId: 'resend-1' })
    expect(st.deliveries[0].requestSha256).not.toBe(firstHash)
  })
})

describe('UNKNOWN 자동 확정(sweep)', () => {
  const unknownRow = async () => {
    sendMock.mockResolvedValueOnce({ ok: false, status: 500, code: null })
    await sendInquiryReplyViaWorkdeck(input()).catch(() => undefined)
    st.deliveries[0].createdAt = new Date(Date.now() - 5 * 60_000)
    sendMock.mockClear()
  }
  it('같은 키·같은 본문으로 다시 POST → 성공이면 SENT·성공 기록', async () => {
    await unknownRow()
    sendMock.mockResolvedValue({ ok: true, id: 'resend-1', replayed: true })
    const out = await confirmWorkdeckSends()
    expect(out).toMatchObject({ confirmed: 1 })
    expect(sendMock.mock.calls[0][0].idempotencyKey).toBe('inquiry-reply/m1')
    expect(st.deliveries[0]).toMatchObject({ status: 'SENT', providerId: 'resend-1' })
    expect(recordMock).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'c1',
        messageId: 'm1',
        actionId: 'a1',
        sentMessageId: 'resend-1',
        via: 'workdeck',
      })
    )
  })
  it('아직 불명이면 그대로 두고 성공 기록도 없다', async () => {
    await unknownRow()
    sendMock.mockResolvedValue({ ok: false, status: 503, code: null })
    await confirmWorkdeckSends()
    expect(st.deliveries[0].status).toBe('SENDING')
    expect(recordMock).not.toHaveBeenCalled()
  })
  it('확정 실패(4xx)면 FAILED 로 바꾸고 대화 잠금을 푼다', async () => {
    await unknownRow()
    sendMock.mockResolvedValue({ ok: false, status: 422, code: 'validation_error' })
    const out = await confirmWorkdeckSends()
    expect(out).toMatchObject({ released: 1 })
    expect(st.deliveries[0].status).toBe('FAILED')
    expect(
      (p.inquiryConversation as { updateMany: jest.Mock }).updateMany.mock.calls[0][0].data
    ).toEqual({ sendState: 'IDLE', sendLockActionId: null })
  })
  it('2분이 안 지난 행은 건드리지 않는다', async () => {
    await unknownRow()
    st.deliveries[0].createdAt = new Date()
    await confirmWorkdeckSends()
    expect(sendMock).not.toHaveBeenCalled()
  })
  it('본문이 달라졌으면(요청 해시 불일치) 다시 보내지 않고 FAILED_UNKNOWN + 알림', async () => {
    await unknownRow()
    ;(st.msg as { bodyText: string }).bodyText = '바뀐 본문'
    await confirmWorkdeckSends()
    expect(sendMock).not.toHaveBeenCalled()
    expect(st.deliveries[0].status).toBe('FAILED_UNKNOWN')
    expect(alertMock).toHaveBeenCalledTimes(1)
  })
  it('23시간 안에 확정하지 못하면 FAILED_UNKNOWN + 운영 알림', async () => {
    await unknownRow()
    st.deliveries[0].createdAt = new Date(Date.now() - 24 * 3600_000)
    const out = await confirmWorkdeckSends()
    expect(out).toMatchObject({ gaveUp: 1 })
    expect(st.deliveries[0].status).toBe('FAILED_UNKNOWN')
    expect(alertMock).toHaveBeenCalledTimes(1)
    expect(sendMock).not.toHaveBeenCalled()
  })
})

describe('자동 확정 보강 — 잠금 확인·성공 기록 보정', () => {
  const unknownRow = async () => {
    sendMock.mockResolvedValueOnce({ ok: false, status: 500, code: null })
    await sendInquiryReplyViaWorkdeck(input()).catch(() => undefined)
    st.deliveries[0].createdAt = new Date(Date.now() - 5 * 60_000)
    sendMock.mockClear()
  }
  const conv = () => st.msg!.conversation as { sendState: string; sendLockActionId: string | null }

  it('대화 잠금이 풀렸으면(IDLE) 다시 POST 하지 않고 FAILED_UNKNOWN + 운영 알림', async () => {
    await unknownRow()
    conv().sendState = 'IDLE'
    conv().sendLockActionId = null
    const out = await confirmWorkdeckSends()
    expect(sendMock).not.toHaveBeenCalled()
    expect(out).toMatchObject({ gaveUp: 1 })
    expect(st.deliveries[0].status).toBe('FAILED_UNKNOWN')
    expect(alertMock).toHaveBeenCalledTimes(1)
  })
  it('다른 action 이 잠그고 있어도 다시 POST 하지 않는다', async () => {
    await unknownRow()
    conv().sendLockActionId = 'other'
    await confirmWorkdeckSends()
    expect(sendMock).not.toHaveBeenCalled()
    expect(st.deliveries[0].status).toBe('FAILED_UNKNOWN')
  })
  it('발송 4xx 확정 실패 기록(FAILED)이 실패해 SENDING 이 남고 대화가 IDLE 로 풀리면, 이후 sweep 은 재발송하지 않는다', async () => {
    sendMock.mockResolvedValueOnce({ ok: false, status: 422, code: 'validation_error' })
    ;(p.inquiryReplyDelivery as { updateMany: jest.Mock }).updateMany.mockImplementationOnce(
      async () => {
        throw new Error('db')
      }
    )
    // 처음엔 SENDING 으로 만든 행 갱신까지 영향받지 않도록 예약 뒤 FAILED 갱신만 실패시킨다
    await sendInquiryReplyViaWorkdeck(input()).catch(() => undefined)
    st.deliveries[0].status = 'SENDING'
    st.deliveries[0].createdAt = new Date(Date.now() - 5 * 60_000)
    conv().sendState = 'IDLE'
    conv().sendLockActionId = null
    await confirmWorkdeckSends()
    expect(sendMock).toHaveBeenCalledTimes(1) // 처음 시도뿐
    expect(st.deliveries[0].status).toBe('FAILED_UNKNOWN')
  })

  const sentRow = (status = 'SENT') => {
    st.deliveries.push({
      id: 'dx',
      spaceId: 'sp1',
      messageId: 'm1',
      idempotencyKey: 'inquiry-reply/m1',
      requestSha256: 'x',
      mailSnapshot: mail,
      providerId: 'resend-9',
      status,
      createdAt: new Date(),
    })
  }
  it.each(['SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED'])(
    '발송됐지만(%s) 대화가 UNKNOWN·같은 action 잠금이면 성공 기록을 맞춘다(재발송 없음)',
    async (status) => {
      sentRow(status)
      const out = await confirmWorkdeckSends()
      expect(out).toMatchObject({ repaired: 1 })
      expect(sendMock).not.toHaveBeenCalled()
      expect(recordMock).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: 'c1',
          messageId: 'm1',
          actionId: 'a1',
          sentMessageId: 'resend-9',
          via: 'workdeck',
        })
      )
    }
  )
  it('잠금이 다른 action 이면 보정하지 않는다', async () => {
    sentRow()
    conv().sendLockActionId = 'other'
    await confirmWorkdeckSends()
    expect(recordMock).not.toHaveBeenCalled()
  })
})
