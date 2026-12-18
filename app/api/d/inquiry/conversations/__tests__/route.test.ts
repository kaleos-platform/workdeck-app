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

describe('상태 필터', () => {
  const get = (qs: string) =>
    GET(new NextRequest(`http://localhost/api/d/inquiry/conversations${qs}`))

  beforeEach(() => {
    p.inquiryConversation.findMany.mockReset().mockResolvedValue([])
    p.inquiryConversation.count.mockClear()
  })

  it('OPEN 은 진행 중 3상태를 오래된 순으로', async () => {
    await get('?status=OPEN')
    const arg = p.inquiryConversation.findMany.mock.calls.at(-1)![0]
    expect(arg.where.status).toEqual({ in: ['NEEDS_REPLY', 'DRAFT_READY', 'ON_HOLD'] })
    expect(arg.orderBy).toEqual([{ createdAt: 'asc' }, { id: 'asc' }])
  })

  it('ALL 은 스팸 제외 최신순', async () => {
    await get('?status=ALL')
    const arg = p.inquiryConversation.findMany.mock.calls.at(-1)![0]
    expect(arg.where.status).toEqual({ not: 'SPAM_SUSPECTED' })
    expect(arg.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }])
  })

  it('ON_HOLD 를 허용하고 holdReason 을 싣는다', async () => {
    p.inquiryConversation.findMany.mockResolvedValue([
      { id: 'c1', status: 'ON_HOLD', holdReason: '재고 확인 중', messages: [] },
    ])
    const res = await get('?status=ON_HOLD')
    const arg = p.inquiryConversation.findMany.mock.calls.at(-1)![0]
    expect(arg.where.status).toBe('ON_HOLD')
    expect(arg.select.holdReason).toBe(true)
    expect((await res!.json()).conversations[0].holdReason).toBe('재고 확인 중')
  })

  it('counts 에 OPEN·ALL 합계', async () => {
    p.inquiryConversation.groupBy.mockResolvedValueOnce([
      { status: 'NEEDS_REPLY', _count: { _all: 2 } },
      { status: 'DRAFT_READY', _count: { _all: 1 } },
      { status: 'ON_HOLD', _count: { _all: 4 } },
      { status: 'REPLIED', _count: { _all: 5 } },
      { status: 'SPAM_SUSPECTED', _count: { _all: 9 } },
    ] as never)
    const body = await (await get('?status=OPEN'))!.json()
    expect(body.counts.OPEN).toBe(7)
    expect(body.counts.ALL).toBe(12)
    expect(body.counts.SPAM_SUSPECTED).toBe(9)
  })
})
