/** @jest-environment node */
import { runInquiryPendingReminder } from '../pending-reminder'

const NOW = new Date('2026-12-13T00:20:00.000Z')
const DAY_MS = 24 * 60 * 60 * 1000
const rows: { spaceId: string; status: string; createdAt: Date; body: string; email: string }[] = []
const decks: { spaceId: string; deckAppId: string; isActive: boolean }[] = []
const channels: { spaceId: string; kind: string }[] = []
const blocked = new Set<string>()
type AggregateQuery = {
  by: string[]
  where: { status: { in: string[] }; createdAt: { lte: Date } }
  _count: { _all: boolean }
  _min: { createdAt: boolean }
}
const db = {
  inquiryConversation: {
    groupBy: jest.fn(async ({ where }: AggregateQuery) => {
      const groups = new Map<string, typeof rows>()
      for (const row of rows) {
        if (!where.status.in.includes(row.status) || row.createdAt > where.createdAt.lte) continue
        groups.set(row.spaceId, [...(groups.get(row.spaceId) ?? []), row])
      }
      return [...groups].map(([spaceId, pending]) => ({
        spaceId,
        _count: { _all: pending.length },
        _min: { createdAt: new Date(Math.min(...pending.map((r) => r.createdAt.getTime()))) },
      }))
    }),
  },
  deckInstance: {
    findUnique: jest.fn(
      async ({ where }: { where: { spaceId_deckAppId: { spaceId: string; deckAppId: string } } }) =>
        decks.find(
          (d) =>
            d.spaceId === where.spaceId_deckAppId.spaceId &&
            d.deckAppId === where.spaceId_deckAppId.deckAppId
        ) ?? null
    ),
  },
  spaceSlackChannel: {
    findMany: jest.fn(
      async ({ where }: { where: { spaceId: { in: string[] }; kind: { in: string[] } } }) =>
        channels
          .filter((c) => where.spaceId.in.includes(c.spaceId) && where.kind.in.includes(c.kind))
          .map(({ spaceId }) => ({ spaceId }))
    ),
  },
}
const note = jest.fn<Promise<{ ok: boolean; reason?: string }>, [string, string]>()
const writable = jest.fn<Promise<string | null>, [string, string]>(async (spaceId) =>
  blocked.has(spaceId) ? 'blocked' : null
)
const appUrl = jest.fn((path: string) => `https://app.example.test${path}`)
const cron = jest.fn<
  unknown,
  [string, () => Promise<unknown>, string, (detail: Record<string, unknown>) => boolean]
>()
jest.mock('server-only', () => ({}))
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return db
  },
}))
jest.mock('@/lib/inquiry/notify', () => ({
  postInquiryChannelNote: (...args: [string, string]) => note(...args),
}))
jest.mock('@/lib/billing/entitlement', () => ({
  assertDeckWritable: (...args: [string, string]) => writable(...args),
}))
jest.mock('@/lib/inquiry/submit', () => ({ INQUIRY_DECK_ID: 'inquiry' }))
jest.mock('@/lib/domain', () => ({ buildAppUrl: (path: string) => appUrl(path) }))
jest.mock('@/lib/cron/with-cron-run', () => ({
  withCronRun: (...args: Parameters<typeof cron>) => cron(...args),
}))

function seed(spaceId: string, status = 'NEEDS_REPLY', ageMs = DAY_MS) {
  rows.push({
    spaceId,
    status,
    createdAt: new Date(NOW.getTime() - ageMs),
    body: '비밀 문의 본문',
    email: 'private@example.test',
  })
  if (!decks.some((d) => d.spaceId === spaceId))
    decks.push({ spaceId, deckAppId: 'inquiry', isActive: true })
  if (!channels.some((c) => c.spaceId === spaceId)) channels.push({ spaceId, kind: 'inquiry' })
}
beforeEach(() => {
  jest.clearAllMocks()
  rows.length = decks.length = channels.length = 0
  blocked.clear()
  note.mockReset().mockResolvedValue({ ok: true })
})

it('24시간 경계를 포함한 답장 대기 상태만 Space별로 한 번 집계하고 집계와 주소만 보낸다', async () => {
  seed('a', 'NEEDS_REPLY', DAY_MS * 3.9)
  seed('a', 'DRAFT_READY')
  seed('b', 'DRAFT_READY', DAY_MS * 2)
  for (const status of ['REPLIED', 'RESOLVED_NO_REPLY', 'SPAM_SUSPECTED'])
    seed('a', status, DAY_MS * 8)
  seed('a', 'NEEDS_REPLY', DAY_MS - 1)
  seed('a', 'DRAFT_READY', 23 * 60 * 60 * 1000)
  expect(await runInquiryPendingReminder(NOW)).toEqual({ spaces: 2, posted: 2, failed: 0 })
  expect(db.inquiryConversation.groupBy).toHaveBeenCalledTimes(1)
  expect(db.inquiryConversation.groupBy).toHaveBeenCalledWith({
    by: ['spaceId'],
    where: {
      status: { in: ['NEEDS_REPLY', 'DRAFT_READY'] },
      createdAt: { lte: new Date(NOW.getTime() - DAY_MS) },
    },
    _count: { _all: true },
    _min: { createdAt: true },
  })
  expect(note).toHaveBeenCalledWith(
    'a',
    '답장 대기 문의 2건 — 가장 오래된 건 접수 후 3일\n확인: https://app.example.test/d/inquiry/inbox?status=OPEN'
  )
  expect(note).toHaveBeenCalledWith(
    'b',
    '답장 대기 문의 1건 — 가장 오래된 건 접수 후 2일\n확인: https://app.example.test/d/inquiry/inbox?status=OPEN'
  )
  expect(appUrl).toHaveBeenCalledWith('/d/inquiry/inbox?status=OPEN')
  expect(JSON.stringify(note.mock.calls)).not.toMatch(/비밀 문의 본문|private@example.test/)
  expect(db.spaceSlackChannel.findMany).toHaveBeenCalledWith({
    where: { spaceId: { in: ['a', 'b'] }, kind: { in: ['inquiry', 'approvals'] } },
    select: { spaceId: true },
  })
})

it('0건은 보내지 않고 채널 조회도 하지 않는다', async () => {
  seed('recent', 'NEEDS_REPLY', DAY_MS - 1)
  expect(await runInquiryPendingReminder(NOW)).toEqual({ spaces: 0, posted: 0, failed: 0 })
  expect(note).not.toHaveBeenCalled()
  expect(db.spaceSlackChannel.findMany).not.toHaveBeenCalled()
})

it('비활성·없는 덱·쓰기 차단·채널 없음은 제외하고 approvals 채널은 대상으로 삼는다', async () => {
  for (const id of ['inactive', 'missing', 'blocked', 'no-channel', 'other-kind', 'approvals'])
    seed(id)
  decks[0].isActive = false
  decks.splice(
    decks.findIndex((d) => d.spaceId === 'missing'),
    1
  )
  blocked.add('blocked')
  channels.splice(
    channels.findIndex((c) => c.spaceId === 'no-channel'),
    1
  )
  channels.find((c) => c.spaceId === 'other-kind')!.kind = 'general'
  channels.find((c) => c.spaceId === 'approvals')!.kind = 'approvals'
  expect(await runInquiryPendingReminder(NOW)).toEqual({ spaces: 1, posted: 1, failed: 0 })
  expect(note).toHaveBeenCalledTimes(1)
  expect(note.mock.calls[0][0]).toBe('approvals')
  expect(writable).toHaveBeenCalledWith('blocked', 'inquiry')
})

it.each(['post_failed', 'no_installation', 'throw'])(
  '한 Space의 %s 실패 뒤에도 다음 Space를 보낸다',
  async (reason) => {
    seed('fail')
    seed('ok')
    if (reason === 'throw') note.mockRejectedValueOnce(new Error('send failed'))
    else note.mockResolvedValueOnce({ ok: false, reason })
    expect(await runInquiryPendingReminder(NOW)).toEqual({ spaces: 2, posted: 1, failed: 1 })
    expect(note).toHaveBeenCalledTimes(2)
    expect(note.mock.calls[1][0]).toBe('ok')
  }
)

it('Space별 적격성 조회 예외도 실패로 세고 다음 Space를 계속 처리한다', async () => {
  seed('fail')
  seed('ok')
  db.deckInstance.findUnique.mockRejectedValueOnce(new Error('lookup failed'))
  expect(await runInquiryPendingReminder(NOW)).toMatchObject({ posted: 1, failed: 1 })
  expect(note.mock.calls[0][0]).toBe('ok')
})

it('cron은 cron-secret 인증을 사용하고 failed가 하나라도 있으면 실패로 판정한다', async () => {
  await import('../../../../app/api/cron/inquiry-pending-reminder/route')
  expect(cron).toHaveBeenCalledTimes(1)
  const [path, handler, auth, isOk] = cron.mock.calls[0]
  expect(path).toBe('/api/cron/inquiry-pending-reminder')
  expect(auth).toBe('cron-secret')
  expect(isOk({ spaces: 2, posted: 1, failed: 1 })).toBe(false)
  expect(isOk({ spaces: 2, posted: 2, failed: 0 })).toBe(true)
  expect(isOk({ spaces: 0, posted: 0, failed: 0 })).toBe(true)
  expect(await handler()).toEqual({ spaces: 0, posted: 0, failed: 0 })
})

it('보류(ON_HOLD) 문의는 답장 대기 집계에서 제외된다', async () => {
  seed('a', 'ON_HOLD', DAY_MS * 5)
  expect(await runInquiryPendingReminder(NOW)).toEqual({ spaces: 0, posted: 0, failed: 0 })
  expect(note).not.toHaveBeenCalled()
})
