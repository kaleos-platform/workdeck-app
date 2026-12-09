/** @jest-environment node */
import { NextRequest } from 'next/server'
import { GET } from '../route'

jest.mock('@/lib/api-helpers', () => ({
  ...jest.requireActual('@/lib/api-helpers'),
  resolveDeckContext: async () => ({ user: { id: 'u1' }, space: { id: 's1' }, role: 'MEMBER' }),
}))
jest.mock('@/lib/inquiry/pii', () => ({
  decryptInquiryContact: () => ({ name: '홍', email: 'kim@gmail.com', phone: null }),
}))
const p = {
  inquiryConversation: { findFirst: jest.fn(), findMany: jest.fn() },
  inquirySettings: { findUnique: jest.fn() },
  inquiryBrandSetting: { findMany: jest.fn() },
  agentPendingAction: { findUnique: jest.fn() },
  inquiryMailbox: { findFirst: jest.fn() },
  space: { findUnique: jest.fn(async () => ({ name: '미닝랩 공간' })) },
  companyProfile: { findUnique: jest.fn(async () => null) },
  brand: { findFirst: jest.fn(async () => null) },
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
