/** @jest-environment node */
import { NextRequest } from 'next/server'
import { POST } from '../route'

const submitInquiry = jest.fn()
jest.mock('@/lib/inquiry/submit', () => ({
  submitInquiry: (...a: unknown[]) => submitInquiry(...a),
}))
jest.mock('@/lib/inquiry/ai-triage', () => ({ runTriageAfterSubmit: jest.fn() }))
jest.mock('next/server', () => ({
  ...jest.requireActual('next/server'),
  after: jest.fn(),
}))

const call = (chat: unknown) =>
  POST(
    new NextRequest('http://localhost/api/inquiry-public/forms/f/submissions', {
      method: 'POST',
      body: JSON.stringify({
        name: '홍',
        email: 'a@b.co',
        body: '문의',
        consent: true,
        categoryKey: 'delivery',
        ...(chat === undefined ? {} : { chat }),
      }),
    }),
    { params: Promise.resolve({ formUuid: 'f' }) }
  )

describe('POST submissions — chat 메타', () => {
  it.each([['str'], [[1, 2]], [{ chatId: 5 }], [undefined]])(
    'chat=%j 이 깨져도 스키마는 통과해 접수된다',
    async (chat) => {
      submitInquiry.mockResolvedValue({ ok: true, conversationId: 'c', status: 'SPAM_SUSPECTED' })
      const res = await call(chat)
      expect(res.status).toBe(201)
      expect(submitInquiry.mock.calls.at(-1)![0].input).toMatchObject({
        categoryKey: 'delivery',
        ...(chat === undefined ? {} : { chat }),
      })
    }
  )
})
