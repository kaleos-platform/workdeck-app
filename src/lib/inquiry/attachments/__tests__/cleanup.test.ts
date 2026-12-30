/** @jest-environment node */
import { runInquiryAttachmentCleanup } from '../cleanup'

const p = {
  inquiryConversation: { findMany: jest.fn() },
  inquiryFileDeletion: { findMany: jest.fn(), count: jest.fn() },
  $transaction: jest.fn(),
}
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return p
  },
}))
const ledgerLiveAttachments = jest.fn()
const drainLedger = jest.fn()
jest.mock('../ledger', () => ({
  ledgerLiveAttachments: (...a: unknown[]) => ledgerLiveAttachments(...a),
  drainLedger: (...a: unknown[]) => drainLedger(...a),
}))
const captureMessage = jest.fn()
jest.mock('@sentry/nextjs', () => ({ captureMessage: (...a: unknown[]) => captureMessage(...a) }))

const NOW = new Date('2026-12-29T00:00:00Z')

beforeEach(() => {
  jest.resetAllMocks()
  p.$transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn({ tx: true }))
  p.inquiryConversation.findMany.mockResolvedValue([])
  p.inquiryFileDeletion.findMany.mockResolvedValue([])
  p.inquiryFileDeletion.count.mockResolvedValue(0)
  drainLedger.mockResolvedValue({ done: 0, failed: 0 })
})

describe('runInquiryAttachmentCleanup', () => {
  it('종결 30일 지난 REPLIED/RESOLVED_NO_REPLY 만 조회한다(보류·답장 필요 제외)', async () => {
    await runInquiryAttachmentCleanup(NOW)
    const { where, take } = p.inquiryConversation.findMany.mock.calls[0][0]
    expect(where.status).toEqual({ in: ['REPLIED', 'RESOLVED_NO_REPLY'] })
    expect(where.closedAt).toEqual({ lte: new Date('2026-11-29T00:00:00Z') })
    expect(where.attachments).toEqual({ some: { deletedAt: null } })
    expect(take).toBe(100)
  })

  it('만료 대화는 트랜잭션에서 mark 하고 원장을 drain 한다', async () => {
    p.inquiryConversation.findMany.mockResolvedValue([{ id: 'c1' }])
    ledgerLiveAttachments.mockResolvedValue({ ledgerIds: ['L1'], paths: ['a'] })
    p.inquiryFileDeletion.findMany.mockResolvedValue([{ id: 'L1' }, { id: 'L0' }])
    drainLedger.mockResolvedValue({ done: 2, failed: 0 })
    const r = await runInquiryAttachmentCleanup(NOW)
    expect(ledgerLiveAttachments).toHaveBeenCalledWith(
      { tx: true },
      { conversationId: 'c1' },
      'mark',
      NOW
    )
    expect(drainLedger.mock.calls[0][0].sort()).toEqual(['L0', 'L1'])
    expect(r).toEqual({ expired: 1, retried: 2, failed: 0 })
  })

  it('재시도 대상은 claimableAt <= now 만(업로드 예약 제외)', async () => {
    await runInquiryAttachmentCleanup(NOW)
    const a = p.inquiryFileDeletion.findMany.mock.calls[0][0]
    expect(a.where).toEqual({ claimableAt: { lte: NOW } })
    expect(a.take).toBe(100)
  })

  it('drain 실패와 mark 오류는 failed 로 센다', async () => {
    p.inquiryConversation.findMany.mockResolvedValue([{ id: 'c1' }, { id: 'c2' }])
    ledgerLiveAttachments
      .mockRejectedValueOnce(new Error('x'))
      .mockResolvedValueOnce({ ledgerIds: ['L2'], paths: [] })
    drainLedger.mockResolvedValue({ done: 0, failed: 1 })
    const r = await runInquiryAttachmentCleanup(NOW)
    expect(r).toEqual({ expired: 1, retried: 0, failed: 2 })
  })

  it('attempts >= 3 원장이 있으면 count 만 담아 captureMessage 1회', async () => {
    p.inquiryFileDeletion.count.mockResolvedValue(2)
    await runInquiryAttachmentCleanup(NOW)
    expect(p.inquiryFileDeletion.count).toHaveBeenCalledWith({ where: { attempts: { gte: 3 } } })
    expect(captureMessage).toHaveBeenCalledTimes(1)
    expect(captureMessage).toHaveBeenCalledWith('inquiry attachment deletion stuck', {
      extra: { count: 2 },
    })
  })

  it('없으면 알리지 않는다', async () => {
    await runInquiryAttachmentCleanup(NOW)
    expect(captureMessage).not.toHaveBeenCalled()
  })
})
