/** @jest-environment node */
import { proposeInquiryReply } from '../reply'

const p = { inquiryMessage: { findFirst: jest.fn(), update: jest.fn() } }
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return p
  },
}))
const create = jest.fn()
jest.mock('@/lib/agent/actions/create', () => ({
  createPendingAction: (...a: unknown[]) => create(...a),
}))

it('원문이 파기된 문의는 승인 요청을 만들지 않는다', async () => {
  p.inquiryMessage.findFirst.mockResolvedValue({
    bodyText: '초안',
    aiMeta: {},
    conversation: {
      replyCycle: 0,
      rawPurgedAt: new Date(),
      contactEmailHash: null,
      brandId: null,
      brand: null,
    },
  })
  await expect(
    proposeInquiryReply({
      spaceId: 's1',
      conversationId: 'c1',
      messageId: 'm1',
      source: 'SYSTEM',
      actor: { type: 'system', id: 'x' },
    })
  ).rejects.toThrow('파기')
  expect(create).not.toHaveBeenCalled()
})
