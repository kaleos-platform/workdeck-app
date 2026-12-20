/**
 * @jest-environment node
 */
const listIssues30d = jest.fn()
const listComments = jest.fn()
const getResolvedTimes = jest.fn()
jest.mock('server-only', () => ({}))
jest.mock('next/cache', () => ({ unstable_cache: (f: unknown) => f }))
jest.mock('@/lib/sentry/api', () => ({
  listIssues30d: (...a: unknown[]) => listIssues30d(...a),
  listComments: (...a: unknown[]) => listComments(...a),
  getResolvedTimes: (...a: unknown[]) => getResolvedTimes(...a),
}))

import { loadErrorStatus } from '../status-data'

const sig = 'a'.repeat(32)
const issue = (n: number, over = {}) => ({
  id: String(n),
  shortId: `W-${n}`,
  title: 't',
  culprit: '',
  permalink: 'p',
  count: 1,
  userCount: 0,
  firstSeen: new Date().toISOString(),
  // 숫자가 작을수록 최신
  lastSeen: new Date(Date.now() - n * 1000).toISOString(),
  numComments: 0,
  service: 'web',
  status: 'unresolved',
  ...over,
})
const none = { truncated: false }

beforeEach(() => {
  jest.clearAllMocks()
  listComments.mockResolvedValue([])
  getResolvedTimes.mockResolvedValue([])
  listIssues30d.mockImplementation(async (s: string) =>
    s === 'web' ? { issues: [], ...none } : { issues: [], ...none }
  )
})

const serve = (issues: unknown[]) =>
  listIssues30d.mockImplementation(async (s: string) =>
    s === 'web' ? { issues, ...none } : { issues: [], ...none }
  )

it('메모 있는 이슈 80개 → listComments 60회, partial', async () => {
  serve(Array.from({ length: 80 }, (_, i) => issue(i, { numComments: 1 })))
  const r = await loadErrorStatus()
  expect(listComments).toHaveBeenCalledTimes(60)
  expect(r.partial).toBe(true)
  expect(r.missed).toBe(20)
})

it('상세 후보 40개 → 30회, 긴급 회차 이슈가 먼저', async () => {
  const urgent = `autofix:urgent since=${new Date(Date.now() - 86_400_000).toISOString()} by=runner sig=${sig}`
  // 가장 오래된(나중 순위) 이슈 39 가 긴급 회차를 가짐
  serve(
    Array.from({ length: 40 }, (_, i) =>
      issue(i, { status: 'resolved', numComments: i === 39 ? 1 : 0 })
    )
  )
  listComments.mockResolvedValue([{ text: urgent, dateCreated: new Date().toISOString() }])
  await loadErrorStatus()
  expect(getResolvedTimes).toHaveBeenCalledTimes(30)
  expect(getResolvedTimes.mock.calls[0][0]).toBe('39')
})

it('동시 실행 최대 6 / 4', async () => {
  let cur = 0
  let maxC = 0
  let curD = 0
  let maxD = 0
  const track = (inc: () => number, dec: () => void) => async () => {
    inc()
    await new Promise((r) => setTimeout(r, 2))
    dec()
    return []
  }
  listComments.mockImplementation(
    track(
      () => (maxC = Math.max(maxC, ++cur)),
      () => cur--
    )
  )
  getResolvedTimes.mockImplementation(
    track(
      () => (maxD = Math.max(maxD, ++curD)),
      () => curD--
    )
  )
  serve(Array.from({ length: 30 }, (_, i) => issue(i, { status: 'resolved', numComments: 1 })))
  await loadErrorStatus()
  expect(maxC).toBe(6)
  expect(maxD).toBe(4)
})

it('상세 3번째 호출이 429 → 이후 호출 없음, 데이터는 반환', async () => {
  serve(Array.from({ length: 20 }, (_, i) => issue(i, { status: 'resolved' })))
  let n = 0
  getResolvedTimes.mockImplementation(async () => {
    if (++n === 3) throw Object.assign(new Error('Sentry API 429'), { status: 429 })
    return []
  })
  const r = await loadErrorStatus()
  // 429 시점에 이미 시작된 호출(앞선 호출이 먼저 끝나 시작한 것 포함)만 있고 그 뒤로는 시작하지 않는다
  expect(getResolvedTimes.mock.calls.length).toBeLessThanOrEqual(6)
  expect(r.partial).toBe(true)
  expect(r.counts.resolvedNow).toBe(20)
})

it('연속 실패 3회면 중단', async () => {
  serve(Array.from({ length: 20 }, (_, i) => issue(i, { numComments: 1 })))
  listComments.mockRejectedValue(new Error('boom'))
  const r = await loadErrorStatus()
  expect(listComments.mock.calls.length).toBeLessThanOrEqual(8)
  expect(r.missed).toBe(20)
})

it('regressed 미해결 이슈도 상세 조회 → 재발·30일 해결 포함', async () => {
  serve([issue(1, { substatus: 'regressed' })])
  getResolvedTimes.mockResolvedValue([new Date().toISOString()])
  const r = await loadErrorStatus()
  expect(getResolvedTimes).toHaveBeenCalledWith('1')
  expect(r.counts.resolvedIn30d.n).toBe(1)
  expect(r.done[0]).toMatchObject({ relapsed: true })
})

it('상세 한 건 타임아웃 → 그 행만 null(걸린 시간 없음)', async () => {
  serve([issue(1, { status: 'resolved' }), issue(2, { status: 'resolved' })])
  getResolvedTimes.mockImplementation(async (id: string) => {
    if (id === '1') throw new Error('timeout')
    return [new Date().toISOString()]
  })
  const r = await loadErrorStatus()
  expect(r.missed).toBe(1)
  expect(r.done.find((d) => d.id === '1')?.durationMs).toBeUndefined()
  expect(r.done.find((d) => d.id === '2')?.durationMs).toBeDefined()
})

it('listIssues30d reject → loadErrorStatus reject', async () => {
  listIssues30d.mockRejectedValue(new Error('down'))
  await expect(loadErrorStatus()).rejects.toThrow('down')
})
