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
  expect(text).not.toContain('knowledgeMd')
  expect(text).not.toContain('비밀 단가표')
})
