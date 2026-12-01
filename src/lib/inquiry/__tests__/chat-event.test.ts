/** @jest-environment node */
import { recordChatEvent } from '../chat-stats'

type Log = { formId: string; ipHash: string; kind: string; createdAt: Date }
const state: { logs: Log[]; form: { id: string; spaceId: string; isActive: boolean } | null } = {
  logs: [],
  form: { id: 'f1', spaceId: 's1', isActive: true },
}
const upsert = jest.fn()
const lockSql: string[] = []

jest.mock('@/lib/prisma', () => {
  const match = (
    l: Log,
    w: Partial<Log> & { kind?: { in: string[] }; createdAt?: { gte: Date } }
  ) =>
    (!w.formId || l.formId === w.formId) &&
    (!w.ipHash || l.ipHash === w.ipHash) &&
    (!w.kind ||
      (typeof w.kind === 'string'
        ? l.kind === w.kind
        : (w.kind as { in: string[] }).in.includes(l.kind))) &&
    (!w.createdAt || l.createdAt >= w.createdAt.gte)
  const tx = {
    $queryRaw: async (s: TemplateStringsArray, ...v: unknown[]) => {
      lockSql.push(s.join('?') + '|' + v.join(','))
      return []
    },
    inquiryFollowupLog: {
      count: async ({ where }: { where: never }) =>
        state.logs.filter((l) => match(l, where)).length,
      create: async ({ data }: { data: Log }) => void state.logs.push(data),
    },
    inquiryChatDailyStat: { upsert: (...a: unknown[]) => upsert(...a) },
  }
  return {
    prisma: {
      inquiryForm: { findUnique: async () => state.form },
      $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
    },
  }
})
jest.mock('../submit', () => ({
  inquiryIpHash: (h: { get: (k: string) => string | null }) =>
    h.get('x-vercel-forwarded-for') ?? 'unknown',
}))

const NOW = new Date('2026-12-01T03:00:00Z')
const H = (ip = '1.1.1.1') => ({ get: (k: string) => (k === 'x-vercel-forwarded-for' ? ip : null) })
const run = (type: 'resolved' | 'intake_started' = 'resolved', ip?: string) =>
  recordChatEvent({ formUuid: 'u', type, chatId: 'c', headers: H(ip), now: NOW })
const seed = (n: number, o: Partial<Log> = {}) => {
  for (let i = 0; i < n; i++)
    state.logs.push({
      formId: 'f1',
      ipHash: '1.1.1.1',
      kind: 'EVENT_INTAKE',
      createdAt: new Date(NOW.getTime() - 30 * 60_000),
      ...o,
    })
}

beforeEach(() => {
  state.logs = []
  state.form = { id: 'f1', spaceId: 's1', isActive: true }
  upsert.mockReset()
  lockSql.length = 0
})

describe('recordChatEvent', () => {
  test('resolved +1 (lock 안)', async () => {
    expect(await run('resolved')).toBe('ok')
    const day = new Date('2026-12-01T00:00:00.000Z')
    expect(upsert).toHaveBeenCalledWith({
      where: { formId_day: { formId: 'f1', day } },
      create: { formId: 'f1', spaceId: 's1', day, resolved: 1 },
      update: { resolved: { increment: 1 } },
    })
    expect(lockSql[0]).toContain('inquiry-chat-event:f1')
    expect(state.logs[0].kind).toBe('EVENT_RESOLVED')
  })
  test('intake_started +1', async () => {
    expect(await run('intake_started')).toBe('ok')
    expect(upsert.mock.calls[0][0].update).toEqual({ intakeStarted: { increment: 1 } })
  })
  test('폼 하루 2000 넘으면 capped·증가 없음', async () => {
    seed(2000, { ipHash: 'other', createdAt: new Date(NOW.getTime() - 5 * 3600_000) })
    expect(await run()).toBe('capped')
    expect(upsert).not.toHaveBeenCalled()
  })
  test('같은 IP 1시간 11번째 → capped', async () => {
    seed(10)
    expect(await run()).toBe('capped')
    expect(upsert).not.toHaveBeenCalled()
  })
  test('같은 IP·type 10분 안 두 번째 → duplicate, 다른 type 은 통과', async () => {
    expect(await run('resolved')).toBe('ok')
    expect(await run('resolved')).toBe('duplicate')
    expect(await run('intake_started')).toBe('ok')
    expect(upsert).toHaveBeenCalledTimes(2)
  })
  test('비활성·없는 폼 not_found', async () => {
    state.form = { id: 'f1', spaceId: 's1', isActive: false }
    expect(await run()).toBe('not_found')
    state.form = null
    expect(await run()).toBe('not_found')
  })
})
