/** @jest-environment node */
import { NextRequest } from 'next/server'
import { POST } from '../route'
import { issueFormToken } from '@/lib/inquiry/spam'

const answer = jest.fn()
jest.mock('@/lib/inquiry/chat-answer', () => ({
  answerChatQuestion: (...a: unknown[]) => answer(...a),
}))

const CID = '123e4567-e89b-42d3-a456-426614174000'
const call = (token: string) =>
  POST(
    new NextRequest('http://x/api/inquiry-public/forms/u1/answer', {
      method: 'POST',
      body: JSON.stringify({ chatId: CID, token, question: '질문' }),
    }),
    { params: Promise.resolve({ formUuid: 'u1' }) }
  )

beforeEach(() => {
  process.env.INQUIRY_HMAC_KEY = 'a'.repeat(64)
  answer.mockReset()
  answer.mockResolvedValue({ ok: true, kind: 'intake', reason: 'unknown' })
})

test('잘못된 토큰은 AI 호출 없이 intake unavailable', async () => {
  const r = await call('garbage')
  expect(await r.json()).toEqual({ kind: 'intake', reason: 'unavailable' })
  expect(answer).not.toHaveBeenCalled()
})

test('만료 토큰도 거절', async () => {
  const r = await call(issueFormToken('u1', Date.now() - 25 * 60 * 60 * 1000))
  expect((await r.json()).reason).toBe('unavailable')
  expect(answer).not.toHaveBeenCalled()
})

test('too_fast 토큰(방금 발급)은 허용', async () => {
  const r = await call(issueFormToken('u1', Date.now()))
  expect((await r.json()).reason).toBe('unknown')
  expect(answer).toHaveBeenCalledTimes(1)
})
