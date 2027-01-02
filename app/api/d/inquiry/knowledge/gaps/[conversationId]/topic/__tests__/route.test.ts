/** @jest-environment node */
import { NextRequest, NextResponse } from 'next/server'
import { POST } from '../route'

const ctx = { role: 'ADMIN' as 'MEMBER' | 'ADMIN', locked: false }
jest.mock('@/lib/api-helpers', () => ({
  ...jest.requireActual('@/lib/api-helpers'),
  resolveDeckContext: async (_id: string, opts?: { write?: boolean }) =>
    opts?.write && ctx.locked
      ? { error: NextResponse.json({ message: '구독 만료' }, { status: 402 }) }
      : { user: { id: 'u1' }, space: { id: 's1' }, role: ctx.role },
  assertRole: (role: string) =>
    role === 'MEMBER' ? NextResponse.json({ message: '권한' }, { status: 403 }) : null,
}))

const findFirst = jest.fn()
jest.mock('@/lib/prisma', () => ({
  prisma: { inquiryConversation: { findFirst: (...a: unknown[]) => findFirst(...a) } },
}))
const generate = jest.fn()
jest.mock('@/lib/ai/resolve', () => ({ generateTextForSpace: (...a: unknown[]) => generate(...a) }))
let aiEnabled = true
jest.mock('@/lib/inquiry/categories', () => ({
  getInquirySettings: async () => ({ aiEnabled }),
}))
let allowed = true
jest.mock('@/lib/inquiry/knowledge-test', () => ({ providerAllowed: async () => allowed }))
const reserve = jest.fn()
jest.mock('@/lib/inquiry/knowledge-test-rate', () => ({
  reserveKnowledgeTest: (...a: unknown[]) => reserve(...a),
}))

const call = async (body: unknown = {}) =>
  (await POST(
    new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }),
    {
      params: Promise.resolve({ conversationId: 'c1' }),
    }
  ))!
const reply = (content: string) => generate.mockResolvedValue({ result: { content } })

beforeEach(() => {
  jest.clearAllMocks()
  ctx.role = 'ADMIN'
  ctx.locked = false
  aiEnabled = true
  allowed = true
  findFirst.mockResolvedValue({ summary: '제주 배송 기간을 묻는 문의' })
  reserve.mockResolvedValue('ok')
  reply('{"topic":"배송 기간"}')
})

test('추천 — Space 조건으로 읽고, 한도를 예약한 뒤 요약·안내 내용을 보낸다', async () => {
  const res = await call({ answer: '3일 걸려요' })
  expect(await res.json()).toEqual({ topic: '배송 기간' })
  expect(findFirst.mock.calls[0]![0].where).toMatchObject({ id: 'c1', spaceId: 's1' })
  expect(reserve).toHaveBeenCalledWith('s1', 'u1')
  expect(generate.mock.calls[0]![1].messages[0].content).toContain('3일 걸려요')
})

test('20자로 자른다', async () => {
  reply(JSON.stringify({ topic: '가'.repeat(30) }))
  expect(await (await call()).json()).toEqual({ topic: '가'.repeat(20) })
})

test.each<[string, () => void, number]>([
  ['MEMBER', () => (ctx.role = 'MEMBER'), 403],
  ['덱 잠김', () => (ctx.locked = true), 402],
  ['다른 공간 문의', () => findFirst.mockResolvedValue(null), 404],
])('%s → 거절, 예약·AI 없음', async (_n, arrange, status) => {
  arrange()
  expect((await call()).status).toBe(status)
  expect(reserve).not.toHaveBeenCalled()
  expect(generate).not.toHaveBeenCalled()
})

test('안내 내용 2,000자 초과 → 400', async () => {
  expect((await call({ answer: 'a'.repeat(2001) })).status).toBe(400)
  expect(generate).not.toHaveBeenCalled()
})

test('개인정보가 있으면 호출하지 않고 알린다', async () => {
  const res = await call({ answer: '010-1234-5678 로 연락 주세요' })
  expect(await res.json()).toEqual({ topic: null, message: '개인정보가 있어 추천하지 않아요' })
  expect(reserve).not.toHaveBeenCalled()
  expect(generate).not.toHaveBeenCalled()
})

test.each<[string, () => void]>([
  ['요약 없음', () => findFirst.mockResolvedValue({ summary: null })],
  ['AI 끔', () => (aiEnabled = false)],
  ['허용 안 된 공급자', () => (allowed = false)],
  ['한도', () => reserve.mockResolvedValue('rate_limited_day')],
])('%s → 빈 응답, AI 없음', async (_n, arrange) => {
  arrange()
  expect(await (await call()).json()).toEqual({ topic: null })
  expect(generate).not.toHaveBeenCalled()
})

test('AI 실패 → 빈 응답, 원문은 로그에 남기지 않는다', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {})
  generate.mockRejectedValue(new Error('제주 배송 기간'))
  expect(await (await call()).json()).toEqual({ topic: null })
  expect(JSON.stringify(log.mock.calls)).not.toContain('제주')
  log.mockRestore()
})
