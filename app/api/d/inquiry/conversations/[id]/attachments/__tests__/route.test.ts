/** @jest-environment node */
import { NextRequest } from 'next/server'
import { GET } from '../route'

const resolve = jest.fn(async (..._a: unknown[]) => ({
  user: { id: 'u1' },
  space: { id: 's1' },
  role: 'MEMBER',
}))
jest.mock('@/lib/api-helpers', () => ({
  ...jest.requireActual('@/lib/api-helpers'),
  resolveDeckContext: (...a: unknown[]) => resolve(...a),
}))
const findConv = jest.fn()
const findAtt = jest.fn()
jest.mock('@/lib/prisma', () => ({
  prisma: {
    inquiryConversation: { findFirst: (...a: unknown[]) => findConv(...a) },
    inquiryAttachment: { findMany: (...a: unknown[]) => findAtt(...a) },
  },
}))
const sign = jest.fn()
jest.mock('@/lib/inquiry/attachments/storage', () => ({
  signInquiryFile: (...a: unknown[]) => sign(...a),
}))

const call = async () =>
  (await GET(new NextRequest('http://localhost/api/d/inquiry/conversations/c1/attachments'), {
    params: Promise.resolve({ id: 'c1' }),
  }))!

beforeEach(() => {
  jest.clearAllMocks()
  findConv.mockResolvedValue({ id: 'c1' })
  findAtt.mockResolvedValue([
    { id: 'a1', path: 'secret/1', mimeType: 'image/jpeg', sizeBytes: 10 },
    { id: 'a2', path: 'secret/2', mimeType: 'image/png', sizeBytes: 20 },
  ])
  sign.mockImplementation(async (p: string) => (p === 'secret/2' ? null : `https://s/${p}`))
})

test('다른 Space 대화는 404, 첨부 조회 없음', async () => {
  findConv.mockResolvedValue(null)
  const res = await call()
  expect(res.status).toBe(404)
  expect(findConv).toHaveBeenCalledWith(
    expect.objectContaining({ where: { id: 'c1', spaceId: 's1' } })
  )
  expect(findAtt).not.toHaveBeenCalled()
})

test('삭제 안 된 첨부만, path 없이, 서명 실패는 url null', async () => {
  const res = await call()
  expect(res.status).toBe(200)
  const body = await res.json()
  expect(findAtt).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { conversationId: 'c1', spaceId: 's1', deletedAt: null },
      orderBy: { createdAt: 'asc' },
    })
  )
  expect(body.attachments).toEqual([
    { id: 'a1', url: 'https://s/secret/1', mimeType: 'image/jpeg', sizeBytes: 10 },
    { id: 'a2', url: null, mimeType: 'image/png', sizeBytes: 20 },
  ])
  expect(JSON.stringify(body)).not.toContain('path')
  expect(sign).toHaveBeenCalledWith('secret/1', 600)
})
