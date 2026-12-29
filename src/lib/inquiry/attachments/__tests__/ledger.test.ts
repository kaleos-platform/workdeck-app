/** @jest-environment node */
import { drainLedger, ledgerLiveAttachments } from '../ledger'

const p = {
  inquiryFileDeletion: {
    updateMany: jest.fn(),
    findUnique: jest.fn(),
    deleteMany: jest.fn(),
    update: jest.fn(),
  },
}
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return p
  },
}))
const removeInquiryFiles = jest.fn()
jest.mock('../storage', () => ({
  removeInquiryFiles: (...a: unknown[]) => removeInquiryFiles(...a),
}))

const tx = {
  inquiryAttachment: { findMany: jest.fn(), deleteMany: jest.fn(), updateMany: jest.fn() },
  inquiryFileDeletion: { create: jest.fn() },
}
const NOW = new Date('2026-12-29T00:00:00Z')

beforeEach(() => {
  jest.resetAllMocks()
})

describe('ledgerLiveAttachments', () => {
  it('Space별로 묶어 원장 생성, delete 는 첨부 행 전부 삭제', async () => {
    tx.inquiryAttachment.findMany.mockResolvedValue([
      { spaceId: 's1', path: 'a', sizeBytes: 10 },
      { spaceId: 's1', path: 'b', sizeBytes: 5 },
      { spaceId: 's2', path: 'c', sizeBytes: 1 },
    ])
    tx.inquiryFileDeletion.create
      .mockResolvedValueOnce({ id: 'L1' })
      .mockResolvedValueOnce({ id: 'L2' })
    const r = await ledgerLiveAttachments(tx as never, { spaceIds: ['s1', 's2'] }, 'delete', NOW)
    expect(r).toEqual({ ledgerIds: ['L1', 'L2'], paths: ['a', 'b', 'c'] })
    expect(tx.inquiryFileDeletion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { spaceId: 's1', paths: ['a', 'b'], bytes: 15, claimableAt: NOW },
      })
    )
    expect(tx.inquiryAttachment.findMany.mock.calls[0][0].where).toEqual({
      spaceId: { in: ['s1', 's2'] },
      deletedAt: null,
    })
    // mark 된 것 포함 전부 삭제(deletedAt 조건 없음)
    expect(tx.inquiryAttachment.deleteMany).toHaveBeenCalledWith({
      where: { spaceId: { in: ['s1', 's2'] } },
    })
  })

  it('mark 된 첨부만 있으면 원장 0, delete 는 행 삭제', async () => {
    tx.inquiryAttachment.findMany.mockResolvedValue([])
    const r = await ledgerLiveAttachments(tx as never, { conversationId: 'c1' }, 'delete', NOW)
    expect(r.ledgerIds).toEqual([])
    expect(tx.inquiryFileDeletion.create).not.toHaveBeenCalled()
    expect(tx.inquiryAttachment.deleteMany).toHaveBeenCalledWith({
      where: { conversationId: 'c1' },
    })
  })

  it('mark 는 행 삭제 없이 deletedAt 설정, 첨부 0건이면 아무것도 안 함', async () => {
    tx.inquiryAttachment.findMany.mockResolvedValue([{ spaceId: 's1', path: 'a', sizeBytes: 1 }])
    tx.inquiryFileDeletion.create.mockResolvedValue({ id: 'L1' })
    await ledgerLiveAttachments(tx as never, { conversationId: 'c1' }, 'mark', NOW)
    expect(tx.inquiryAttachment.deleteMany).not.toHaveBeenCalled()
    expect(tx.inquiryAttachment.updateMany).toHaveBeenCalledWith({
      where: { conversationId: 'c1', deletedAt: null },
      data: { deletedAt: NOW },
    })
    jest.clearAllMocks()
    tx.inquiryAttachment.findMany.mockResolvedValue([])
    await ledgerLiveAttachments(tx as never, { conversationId: 'c1' }, 'mark', NOW)
    expect(tx.inquiryAttachment.updateMany).not.toHaveBeenCalled()
  })
})

describe('drainLedger', () => {
  it('lease 가 이미 잡힌 원장은 건너뛴다', async () => {
    p.inquiryFileDeletion.updateMany.mockResolvedValue({ count: 0 })
    expect(await drainLedger(['L1'], NOW)).toEqual({ done: 0, failed: 0 })
    expect(removeInquiryFiles).not.toHaveBeenCalled()
  })

  it('성공하면 원장 삭제', async () => {
    p.inquiryFileDeletion.updateMany.mockResolvedValue({ count: 1 })
    p.inquiryFileDeletion.findUnique.mockResolvedValue({ paths: ['a'] })
    removeInquiryFiles.mockResolvedValue({ failed: [] })
    expect(await drainLedger(['L1'], NOW)).toEqual({ done: 1, failed: 0 })
    expect(p.inquiryFileDeletion.updateMany.mock.calls[0][0]).toEqual({
      where: { id: 'L1', claimableAt: { lte: NOW } },
      data: { claimableAt: new Date(NOW.getTime() + 600_000) },
    })
    expect(p.inquiryFileDeletion.deleteMany).toHaveBeenCalledWith({ where: { id: 'L1' } })
  })

  it('실패하면 실패 경로만 남기고 attempts+1·경로 없는 lastError', async () => {
    p.inquiryFileDeletion.updateMany.mockResolvedValue({ count: 1 })
    p.inquiryFileDeletion.findUnique.mockResolvedValue({ paths: ['a', 'b'] })
    removeInquiryFiles.mockResolvedValue({ failed: ['b'] })
    expect(await drainLedger(['L1'], NOW)).toEqual({ done: 0, failed: 1 })
    const data = p.inquiryFileDeletion.update.mock.calls[0][0].data
    expect(data).toEqual({
      paths: ['b'],
      attempts: { increment: 1 },
      lastError: expect.not.stringContaining('b/'),
      claimableAt: NOW,
    })
    expect(p.inquiryFileDeletion.deleteMany).not.toHaveBeenCalled()
  })
})
