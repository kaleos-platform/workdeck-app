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

const call = (chat: unknown, over: Record<string, unknown> = {}) =>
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
        ...over,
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

describe('POST submissions — 고객 확인', () => {
  beforeEach(() => {
    submitInquiry.mockReset()
    submitInquiry.mockResolvedValue({ ok: true, conversationId: 'c', status: 'SPAM_SUSPECTED' })
  })

  it.each([
    ['IDENTITY_REQUIRED', 401, '로그인 후 문의해 주세요'],
    ['IDENTITY_INVALID', 409, '계정 확인이 만료됐습니다'],
  ])('%s은 상태와 기계 판독 사유를 반환한다', async (reason, status, message) => {
    submitInquiry.mockResolvedValue({ ok: false, reason })
    const res = await call(undefined, { identity: 'signed-token' })
    expect(res.status).toBe(status)
    expect(await res.json()).toEqual({ message, reason })
    expect(submitInquiry.mock.calls[0]![0].input.identity).toBe('signed-token')
  })

  it.each([{ identity: 'a'.repeat(2049) }, { consent: false }])(
    '잘못된 identity·동의는 코어 호출 전에 거부한다',
    async (over) => {
      const res = await call(undefined, over)
      expect(res.status).toBe(400)
      expect(submitInquiry).not.toHaveBeenCalled()
    }
  )
})
