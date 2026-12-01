/** @jest-environment node */
import { incrementChatStat, kstDay } from '../chat-stats'

const upsert = jest.fn()
jest.mock('@/lib/prisma', () => ({
  prisma: { inquiryChatDailyStat: { upsert: (...a: unknown[]) => upsert(...a) } },
}))

describe('kstDay', () => {
  test('UTC 14:59 는 같은 날, 15:00 은 다음 날', () => {
    expect(kstDay(new Date('2026-12-01T14:59:00Z')).toISOString()).toBe('2026-12-01T00:00:00.000Z')
    expect(kstDay(new Date('2026-12-01T15:00:00Z')).toISOString()).toBe('2026-12-02T00:00:00.000Z')
  })
})

describe('incrementChatStat', () => {
  beforeEach(() => upsert.mockReset())
  test('upsert +1', async () => {
    await incrementChatStat({
      formId: 'f1',
      spaceId: 's1',
      field: 'resolved',
      now: new Date('2026-12-01T15:00:00Z'),
    })
    const day = new Date('2026-12-02T00:00:00.000Z')
    expect(upsert).toHaveBeenCalledWith({
      where: { formId_day: { formId: 'f1', day } },
      create: { formId: 'f1', spaceId: 's1', day, resolved: 1 },
      update: { resolved: { increment: 1 } },
    })
  })
  test('오류는 삼킨다', async () => {
    upsert.mockRejectedValue(new Error('db down'))
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    await expect(
      incrementChatStat({ formId: 'f1', spaceId: 's1', field: 'submitted' })
    ).resolves.toBeUndefined()
  })
})
