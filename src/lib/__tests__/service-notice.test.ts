/** @jest-environment node */
import { getActiveServiceNotice } from '../service-notice'
import { prisma } from '@/lib/prisma'

jest.mock('@/lib/prisma', () => ({ prisma: { serviceNotice: { findFirst: jest.fn() } } }))

const findFirst = jest.mocked(prisma.serviceNotice.findFirst)
const now = new Date('2026-12-14T00:00:00Z')

beforeEach(() => jest.clearAllMocks())

it('활성·기간 안·최신 시작 1개를 조회한다', async () => {
  findFirst.mockResolvedValue({
    id: 'n1',
    level: 'WARNING',
    message: '점검',
    linkUrl: null,
    updatedAt: new Date('2026-12-13T00:00:00Z'),
  } as never)
  const r = await getActiveServiceNotice(now)
  expect(findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: {
        active: true,
        startsAt: { lte: now },
        OR: [{ endsAt: null }, { endsAt: { gt: now } }],
      },
      orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
    })
  )
  expect(r).toEqual({
    id: 'n1',
    level: 'WARNING',
    message: '점검',
    linkUrl: null,
    updatedAt: '2026-12-13T00:00:00.000Z',
  })
})

it('없으면 null', async () => {
  findFirst.mockResolvedValue(null)
  expect(await getActiveServiceNotice(now)).toBeNull()
})

it('DB 오류면 null', async () => {
  findFirst.mockRejectedValue(new Error('down'))
  expect(await getActiveServiceNotice(now)).toBeNull()
})
