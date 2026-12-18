/** @jest-environment node */
import { NextRequest } from 'next/server'
import { GET, PATCH } from '../route'
import { setCategory, setInternalMemo } from '@/lib/inquiry/conversation-ops'

jest.mock('@/lib/inquiry/conversation-ops', () => ({
  setCategory: jest.fn(async () => ({ ok: true })),
  setInternalMemo: jest.fn(async () => ({ ok: true })),
}))
const decryptCustomer = jest.fn()
jest.mock('@/lib/del/encryption', () => ({
  decryptPii: (...a: unknown[]) => decryptCustomer(...a),
}))

jest.mock('@/lib/api-helpers', () => ({
  ...jest.requireActual('@/lib/api-helpers'),
  resolveDeckContext: async () => ({ user: { id: 'u1' }, space: { id: 's1' }, role: 'MEMBER' }),
}))
jest.mock('@/lib/inquiry/pii', () => ({
  ...jest.requireActual('@/lib/inquiry/pii'),
  decryptInquiryContact: () => ({ name: '홍', email: 'kim@gmail.com', phone: null }),
}))
const p = {
  inquiryConversation: { findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  inquirySettings: { findUnique: jest.fn() },
  inquiryBrandSetting: { findMany: jest.fn() },
  agentPendingAction: { findUnique: jest.fn() },
  inquiryMailbox: { findFirst: jest.fn() },
  space: { findUnique: jest.fn(async () => ({ name: '미닝랩 공간' })) },
  companyProfile: { findUnique: jest.fn(async () => null) },
  brand: { findFirst: jest.fn(async () => null) },
  inquiryReplyDelivery: {
    findFirst: jest.fn(async () => null),
    findMany: jest.fn(async (): Promise<{ messageId: string; status: string }[]> => []),
  },
}
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return p
  },
}))

it('상세 GET — replyTemplate·recipientMasked 포함, knowledgeMd 는 응답에 없다', async () => {
  p.inquiryConversation.findFirst.mockResolvedValue({
    id: 'c1',
    status: 'NEEDS_REPLY',
    brandId: null,
    contactEmailHash: null,
    messages: [],
    createdAt: new Date(),
  })
  p.inquirySettings.findUnique.mockResolvedValue(null)
  p.inquiryBrandSetting.findMany.mockResolvedValue([
    {
      brandId: null,
      requiredInfo: [],
      knowledgeMd: '비밀 단가표 12,000원',
      replyTemplateMd: '안녕하세요.',
      signatureMd: '미닝랩',
    },
  ])
  const res = await GET(new NextRequest('http://localhost/x'), {
    params: Promise.resolve({ id: 'c1' }),
  })
  const text = await res!.text()
  const body = JSON.parse(text)
  expect(body.conversation.replyTemplate).toEqual({
    templateMd: '안녕하세요.',
    signatureMd: '미닝랩',
  })
  expect(body.conversation.recipientMasked).toBe('k***@gmail.com')
  // 메일 미리보기 컨텍스트 — 설정이 비어 있으면 기본 표시값, 이름은 작업 공간 이름
  expect(body.conversation.mailPreview).toMatchObject({
    identity: { name: '미닝랩 공간', links: [] },
    footerNote: '',
    show: { logo: true, contact: true, links: true },
  })
  expect(text).not.toContain('knowledgeMd')
  expect(text).not.toContain('비밀 단가표')
})

it('상세 GET — 승인 요청에 묶인 발신 메일함·복구용 sendAttemptAt·잠긴 actionId 포함', async () => {
  const draftAt = new Date()
  p.inquiryConversation.findFirst.mockResolvedValue({
    id: 'c1',
    status: 'DRAFT_READY',
    brandId: null,
    contactEmailHash: null,
    sendState: 'UNKNOWN',
    sendAttemptAt: draftAt,
    sendLockActionId: 'a1',
    messages: [
      { id: 'm1', direction: 'OUTBOUND_DRAFT', bodyText: 'x', aiMeta: {}, pendingActionId: 'a1' },
    ],
    createdAt: new Date(),
  })
  p.inquirySettings.findUnique.mockResolvedValue(null)
  p.inquiryBrandSetting.findMany.mockResolvedValue([])
  p.agentPendingAction.findUnique.mockResolvedValue({
    status: 'EXECUTED',
    error: null,
    expiresAt: new Date(Date.now() + 1000),
    payload: { mailboxId: 'mb1' },
  })
  p.inquiryMailbox.findFirst.mockResolvedValue({
    emailAddress: 'cs@meaninglab.kr',
    status: 'ACTIVE',
  })
  const res = await GET(new NextRequest('http://localhost/x'), {
    params: Promise.resolve({ id: 'c1' }),
  })
  const body = JSON.parse(await res!.text())
  expect(body.conversation.senderMailbox).toEqual({
    emailAddress: 'cs@meaninglab.kr',
    status: 'ACTIVE',
  })
  expect(body.conversation.sendLockActionId).toBe('a1')
  expect(body.conversation.sendAttemptAt).toBe(draftAt.toISOString())
  expect(p.inquiryMailbox.findFirst.mock.calls[0][0].where).toEqual({ id: 'mb1', spaceId: 's1' })
})

describe('상세 GET — replyMailbox(현재 설정) 와 senderMailbox(묶인 값) 구분', () => {
  const detail = async (action: boolean) => {
    p.inquiryConversation.findFirst.mockResolvedValue({
      id: 'c1',
      status: 'DRAFT_READY',
      brandId: null,
      contactEmailHash: null,
      messages: [
        {
          id: 'm1',
          direction: 'OUTBOUND_DRAFT',
          bodyText: 'x',
          aiMeta: {},
          pendingActionId: action ? 'a1' : null,
        },
      ],
      createdAt: new Date(),
    })
    p.inquirySettings.findUnique.mockResolvedValue(null)
    p.agentPendingAction.findUnique.mockResolvedValue({
      status: 'PENDING',
      error: null,
      expiresAt: new Date(Date.now() + 1000),
      payload: { mailboxId: 'mbA' },
    })
    p.inquiryMailbox.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === 'mbA'
        ? { emailAddress: 'a@x.kr', status: 'ACTIVE' }
        : { emailAddress: 'b@x.kr', status: 'REAUTH_REQUIRED' }
    )
    const res = await GET(new NextRequest('http://localhost/x'), {
      params: Promise.resolve({ id: 'c1' }),
    })
    return JSON.parse(await res!.text()).conversation
  }

  it('승인 요청 묶인 메일함 A, 현재 설정 B 이면 senderMailbox=A, replyMailbox=B', async () => {
    p.inquiryBrandSetting.findMany.mockResolvedValue([{ brandId: null, mailboxId: 'mbB' }])
    const c = await detail(true)
    expect(c.senderMailbox).toEqual({ emailAddress: 'a@x.kr', status: 'ACTIVE' })
    expect(c.replyMailbox).toEqual({ emailAddress: 'b@x.kr', status: 'REAUTH_REQUIRED' })
  })

  it('현재 설정에 메일함이 없으면 replyMailbox=null (묶인 senderMailbox 는 유지)', async () => {
    p.inquiryBrandSetting.findMany.mockResolvedValue([])
    const c = await detail(true)
    expect(c.senderMailbox).toEqual({ emailAddress: 'a@x.kr', status: 'ACTIVE' })
    expect(c.replyMailbox).toBeNull()
  })
})

describe('상세 GET — workdeckSender(워크덱 기본 발송)', () => {
  const save = { ...process.env }
  afterEach(() => {
    process.env = { ...save }
  })
  const get = async () => {
    p.inquiryConversation.findFirst.mockResolvedValue({
      id: 'c1',
      status: 'NEEDS_REPLY',
      brandId: null,
      contactEmailHash: null,
      messages: [],
      createdAt: new Date(),
    })
    p.inquirySettings.findUnique.mockResolvedValue(null)
    p.agentPendingAction.findUnique.mockResolvedValue(null)
    const res = await GET(new NextRequest('http://localhost/x'), {
      params: Promise.resolve({ id: 'c1' }),
    })
    return JSON.parse(await res!.text()).conversation
  }

  it('기본 발송을 고른 설정이면 발신 주소·회신 주소·사용 가능 여부를 내려준다', async () => {
    process.env.INQUIRY_REPLY_FROM_ADDRESS = 'reply@reply.workdeck.work'
    process.env.RESEND_API_KEY = 're_x'
    process.env.INQUIRY_WORKDECK_SEND_SPACES = 's1'
    p.inquiryBrandSetting.findMany.mockResolvedValue([
      { brandId: null, mailboxId: null, replyVia: 'workdeck' },
    ])
    p.companyProfile.findUnique.mockResolvedValueOnce({ contactEmail: 'cs@meaninglab.kr' } as never)
    const c = await get()
    expect(c.workdeckSender).toEqual({
      fromAddress: 'reply@reply.workdeck.work',
      replyTo: 'cs@meaninglab.kr',
      available: true,
    })
    expect(c.replyMailbox).toBeNull()
  })

  it('env 가 없으면 available=false, Gmail 설정이면 workdeckSender=null', async () => {
    delete process.env.INQUIRY_REPLY_FROM_ADDRESS
    p.inquiryBrandSetting.findMany.mockResolvedValue([
      { brandId: null, mailboxId: null, replyVia: 'workdeck' },
    ])
    expect((await get()).workdeckSender).toMatchObject({ available: false, fromAddress: null })
    p.inquiryBrandSetting.findMany.mockResolvedValue([
      { brandId: null, mailboxId: 'mb1', replyVia: null },
    ])
    expect((await get()).workdeckSender).toBeNull()
  })
})

it('상세 GET — 보낸 답장 메시지에 워크덱 발송 전달 상태(delivery)를 싣는다', async () => {
  p.inquiryConversation.findFirst.mockResolvedValue({
    id: 'c1',
    status: 'REPLIED',
    brandId: null,
    contactEmailHash: null,
    sendState: 'SENT',
    messages: [
      {
        id: 'm1',
        direction: 'OUTBOUND_SENT',
        bodyText: 'x',
        aiMeta: { sentMail: { via: 'workdeck' } },
      },
      { id: 'm2', direction: 'INBOUND', bodyText: 'q', aiMeta: null },
    ],
    createdAt: new Date(),
  })
  p.inquirySettings.findUnique.mockResolvedValue(null)
  p.inquiryBrandSetting.findMany.mockResolvedValue([])
  p.inquiryReplyDelivery.findMany.mockResolvedValue([{ messageId: 'm1', status: 'BOUNCED' }])
  const res = await GET(new NextRequest('http://localhost/x'), {
    params: Promise.resolve({ id: 'c1' }),
  })
  const body = JSON.parse(await res!.text())
  expect(p.inquiryReplyDelivery.findMany).toHaveBeenCalledWith(
    expect.objectContaining({ where: { spaceId: 's1', messageId: { in: ['m1'] } } })
  )
  expect(body.conversation.messages[0].delivery).toEqual({ status: 'BOUNCED' })
  expect(body.conversation.messages[1].delivery).toBeUndefined()
})

describe('상세 GET 고객 문맥', () => {
  const createdAt = new Date('2026-12-10T00:00:00Z')
  const getCustomer = async (extra: Record<string, unknown> = {}, decryptImpl?: () => string) => {
    p.inquiryConversation.findFirst.mockResolvedValue({
      id: 'c1',
      brandId: null,
      contactEmailHash: null,
      messages: [],
      createdAt,
      customerContextEnc: 'cipher',
      customerContextIv: 'iv',
      identityVerifiedAt: createdAt,
      customerKeyHash: 'customer-hash',
      requesterSpaceId: null,
      rawPurgedAt: null,
      ...extra,
    })
    p.inquiryConversation.count.mockResolvedValue(2)
    p.inquirySettings.findUnique.mockResolvedValue(null)
    p.inquiryBrandSetting.findMany.mockResolvedValue([])
    if (decryptImpl) decryptCustomer.mockImplementation(decryptImpl)
    else
      decryptCustomer.mockReturnValue(
        JSON.stringify({ account: '고객사', accountId: 'a1', uid: 'u1', page: '/orders' })
      )
    const res = await GET(new NextRequest('http://localhost/x'), {
      params: Promise.resolve({ id: 'c1' }),
    })
    if (!res) throw new Error('문의 상세 응답이 없습니다')
    return res.json()
  }
  it('확인된 고객 필드를 복호화하고 같은 Space·고객의 이전 문의 수만 센다', async () => {
    const body = await getCustomer()
    expect(body.customer).toEqual({
      verified: true,
      via: 'signed',
      account: '고객사',
      accountId: 'a1',
      uid: 'u1',
      page: '/orders',
      previousCount: 2,
    })
    expect(p.inquiryConversation.count).toHaveBeenCalledWith({
      where: { spaceId: 's1', customerKeyHash: 'customer-hash', createdAt: { lt: createdAt } },
    })
    expect(JSON.stringify(body)).not.toMatch(/customer-hash|cipher|requesterSpaceId/)
  })
  it('신뢰 경로 requesterSpaceId만 agent 배지로 판단한다', async () => {
    expect((await getCustomer({ requesterSpaceId: 'requester' })).customer.via).toBe('agent')
    expect(
      (await getCustomer({ source: 'agent', identityVerifiedAt: null })).customer.via
    ).toBeNull()
  })
  it('고객 해시가 없으면 이전 문의 수는 0', async () => {
    expect((await getCustomer({ customerKeyHash: null })).customer.previousCount).toBe(0)
  })
  it.each([
    [
      '복호화 실패',
      () => {
        throw new Error('bad decrypt')
      },
    ],
    ['JSON 파싱 실패', () => 'not-json{'],
  ])('고객 문맥 %s여도 상세는 200이고 customer는 null', async (_name, impl) => {
    const res = await getCustomer({}, impl as () => string)
    expect(res.customer).toBeNull()
  })
  it.each([{ rawPurgedAt: createdAt }, { customerContextEnc: null, customerContextIv: null }])(
    '파기된 고객 문맥은 null: %j',
    async (extra) => {
      expect((await getCustomer(extra)).customer).toBeNull()
    }
  )
})

describe('상세 GET — 보류·보관 기한', () => {
  const get = async (row: object) => {
    p.inquiryConversation.findFirst.mockResolvedValue({
      id: 'c1',
      status: 'ON_HOLD',
      brandId: null,
      contactEmailHash: null,
      messages: [],
      createdAt: new Date('2026-01-10T00:00:00Z'),
      lastHandledAt: null,
      rawPurgedAt: null,
      ...row,
    })
    p.inquirySettings.findUnique.mockResolvedValue({
      categories: [],
      aiEnabled: true,
      rawRetentionMonths: 6,
    })
    p.inquiryBrandSetting.findMany.mockResolvedValue([])
    const res = await GET(new NextRequest('http://localhost/x'), {
      params: Promise.resolve({ id: 'c1' }),
    })
    return JSON.parse(await res!.text()).conversation
  }
  it('holdReason·heldAt·rawRetentionUntil 포함', async () => {
    const heldAt = new Date('2026-02-01T00:00:00Z')
    const c = await get({ holdReason: '결제 확인 대기', heldAt })
    expect(c.holdReason).toBe('결제 확인 대기')
    expect(c.internalMemo).toBeNull()
    expect(c.heldAt).toBe(heldAt.toISOString())
    expect(typeof c.rawRetentionUntil).toBe('string')
    const d = new Date(c.rawRetentionUntil)
    const base = new Date('2026-01-10T00:00:00Z')
    base.setMonth(base.getMonth() + 6)
    expect(d.getTime()).toBe(base.getTime())
  })
  it('보류 필드가 없으면 null, 파기된 문의는 rawRetentionUntil null', async () => {
    const c = await get({ rawPurgedAt: new Date() })
    expect(c.holdReason).toBeNull()
    expect(c.heldAt).toBeNull()
    expect(c.rawRetentionUntil).toBeNull()
  })
})

describe('PATCH — 분류·내부 메모', () => {
  const patch = (body: unknown) =>
    PATCH(new NextRequest('http://localhost/x', { method: 'PATCH', body: JSON.stringify(body) }), {
      params: Promise.resolve({ id: 'c1' }),
    })
  beforeEach(() => jest.clearAllMocks())
  it('공백뿐인 메모는 null 로 저장', async () => {
    expect((await patch({ internalMemo: '  ' }))!.status).toBe(200)
    expect(setInternalMemo).toHaveBeenCalledWith('s1', 'c1', null)
  })
  it('메모 내부 공백·앞뒤는 그대로 저장', async () => {
    await patch({ internalMemo: ' a  b ' })
    expect(setInternalMemo).toHaveBeenCalledWith('s1', 'c1', ' a  b ')
  })
  it('2001자·빈 본문은 400', async () => {
    expect((await patch({ internalMemo: 'a'.repeat(2001) }))!.status).toBe(400)
    expect((await patch({}))!.status).toBe(400)
    expect(setInternalMemo).not.toHaveBeenCalled()
  })
  it('category 는 setCategory', async () => {
    await patch({ category: 'x' })
    expect(setCategory).toHaveBeenCalledWith('s1', 'c1', 'x')
    expect(setInternalMemo).not.toHaveBeenCalled()
  })
})
