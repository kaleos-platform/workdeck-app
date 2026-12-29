/** @jest-environment node */
import { recordReplySent } from '../reply-sent'

const p = {
  inquiryConversation: { updateMany: jest.fn() },
  inquiryMessage: { findUnique: jest.fn(), update: jest.fn() },
  $transaction: jest.fn(),
}
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return p
  },
}))

beforeEach(() => {
  jest.resetAllMocks()
  p.$transaction.mockImplementation(async (fn: (t: typeof p) => unknown) => fn(p))
  p.inquiryConversation.updateMany.mockResolvedValue({ count: 1 })
  p.inquiryMessage.findUnique.mockResolvedValue({ aiMeta: {} })
})

it('발송 성공 기록 — 대화 갱신 data 에 보류 필드를 비운다', async () => {
  await recordReplySent({
    spaceId: 's1',
    conversationId: 'c1',
    messageId: 'm1',
    actionId: 'a1',
    replyCycle: 2,
    sentMessageId: 'g-1',
  })
  expect(p.inquiryConversation.updateMany.mock.calls[0]![0].data).toMatchObject({
    sendState: 'SENT',
    status: 'REPLIED',
    closedAt: expect.any(Date),
    holdReason: null,
    heldAt: null,
  })
})
