/** @jest-environment node */
import {
  attachmentsClientConfig,
  inquiryAttachmentsEnabledForSpace,
  inquiryStorageCapBytes,
  inquiryStorageUsedBytes,
} from '../policy'

const MIB = 1024 * 1024

describe('inquiryAttachmentsEnabledForSpace', () => {
  it('env 비면 false, 다른 Space false, 같으면 true', () => {
    expect(inquiryAttachmentsEnabledForSpace('s1', {})).toBe(false)
    expect(inquiryAttachmentsEnabledForSpace('s1', { WORKDECK_INQUIRY_SPACE_ID: '' })).toBe(false)
    expect(inquiryAttachmentsEnabledForSpace('s1', { WORKDECK_INQUIRY_SPACE_ID: 's2' })).toBe(false)
    expect(inquiryAttachmentsEnabledForSpace('s1', { WORKDECK_INQUIRY_SPACE_ID: 's1' })).toBe(true)
  })
})

describe('inquiryStorageCapBytes', () => {
  it.each([
    [undefined, 200 * MIB],
    ['', 200 * MIB],
    ['50', 50 * MIB],
    ['0', 0],
    ['abc', 0],
    ['-1', 0],
    ['1.5', 0],
  ])('%s -> %s', (raw, expected) => {
    expect(inquiryStorageCapBytes('s1', { INQUIRY_STORAGE_CAP_MB: raw })).toBe(expected)
  })
})

describe('attachmentsClientConfig', () => {
  const save = { ...process.env }
  afterEach(() => {
    process.env = { ...save }
  })
  it('허용+상한>0이면 설정, 상한 0이면 null, 비허용이면 null', () => {
    process.env.WORKDECK_INQUIRY_SPACE_ID = 's1'
    delete process.env.INQUIRY_STORAGE_CAP_MB
    expect(attachmentsClientConfig('s1')).toEqual({ maxFiles: 3, maxBytes: 1_048_576 })
    expect(attachmentsClientConfig('s2')).toBeNull()
    process.env.INQUIRY_STORAGE_CAP_MB = 'x'
    expect(attachmentsClientConfig('s1')).toBeNull()
  })
})

describe('inquiryStorageUsedBytes', () => {
  it('첨부 + 원장 합산, null은 0', async () => {
    const db = {
      inquiryAttachment: { aggregate: jest.fn().mockResolvedValue({ _sum: { sizeBytes: 100 } }) },
      inquiryFileDeletion: { aggregate: jest.fn().mockResolvedValue({ _sum: { bytes: 50 } }) },
    }
    await expect(inquiryStorageUsedBytes(db as never, 's1')).resolves.toBe(150)
    expect(db.inquiryAttachment.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { spaceId: 's1', deletedAt: null } })
    )
    db.inquiryAttachment.aggregate.mockResolvedValue({ _sum: { sizeBytes: null } })
    db.inquiryFileDeletion.aggregate.mockResolvedValue({ _sum: { bytes: null } })
    await expect(inquiryStorageUsedBytes(db as never, 's1')).resolves.toBe(0)
  })
})
