/** @jest-environment node */
import { NextRequest } from 'next/server'
import { GET } from '../route'

jest.mock('@/lib/api-helpers', () => ({
  resolveDeckContext: async () => ({ space: { id: 's1' }, role: 'MEMBER' }),
  errorResponse: jest.fn(),
}))
jest.mock('@/lib/inquiry/pii', () => ({ decryptInquiryContact: () => ({ name: '홍' }) }))
const p = {
  inquiryConversation: {
    groupBy: jest.fn(async () => []),
    count: jest.fn(async () => 1),
    findMany: jest.fn(),
  },
}
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return p
  },
}))

it.each([
  [{ identityVerifiedAt: new Date(), requesterSpaceId: null, rawPurgedAt: null }, 'signed'],
  [
    { identityVerifiedAt: new Date(), requesterSpaceId: 'trusted-space', rawPurgedAt: null },
    'agent',
  ],
  [{ identityVerifiedAt: null, requesterSpaceId: null, rawPurgedAt: null, source: 'agent' }, null],
  [
    { identityVerifiedAt: new Date(), requesterSpaceId: 'trusted-space', rawPurgedAt: new Date() },
    null,
  ],
])('목록은 최소 flags로 customerVia만 반환한다: %j', async (flags, via) => {
  p.inquiryConversation.findMany.mockResolvedValue([
    { id: 'c1', status: 'REPLIED', messages: [], ...flags },
  ])
  const body = await (await GET(
    new NextRequest('http://localhost/api/d/inquiry/conversations')
  ))!.json()
  expect(body.conversations[0].customerVia).toBe(via)
  expect(body.conversations[0]).not.toHaveProperty('requesterSpaceId')
  expect(body.conversations[0]).not.toHaveProperty('identityVerifiedAt')
  const select = p.inquiryConversation.findMany.mock.calls.at(-1)![0].select
  expect(select).toMatchObject({
    identityVerifiedAt: true,
    requesterSpaceId: true,
    rawPurgedAt: true,
  })
  for (const key of [
    'customerContextEnc',
    'customerContextIv',
    'customerKeyHash',
    'requesterUserId',
  ])
    expect(select).not.toHaveProperty(key)
})
