/** @jest-environment node */
import { NextRequest } from 'next/server'
import { GET } from '../route'
import { prisma } from '@/lib/prisma'
import { sendSystemNotification } from '@/lib/slack/send-notification'

jest.mock('@/lib/cron/with-cron-run', () => ({
  withCronRun: (_path: string, handler: (r: unknown) => Promise<Record<string, unknown>>) =>
    handler,
}))
jest.mock('@/lib/prisma', () => ({
  prisma: { $queryRaw: jest.fn(), cronRun: { findFirst: jest.fn() } },
}))
jest.mock('@/lib/slack/send-notification', () => ({ sendSystemNotification: jest.fn() }))

const queryRaw = prisma.$queryRaw as unknown as jest.Mock
const findFirst = prisma.cronRun.findFirst as unknown as jest.Mock
const notify = sendSystemNotification as unknown as jest.Mock
const fetchMock = jest.fn()

// 직전 실행이 남긴 샘플(CronRun.detail.sample)을 흉내 낸다. 현재 지표는 항상 같은 값.
const PREV_AGE_MS = 30 * 60 * 1000
let swapPagesDelta = 0 // 직전 대비 증가량
const cpu = 1000
let prevAgeMs: number | null = PREV_AGE_MS
let prevCpuDelta = 1800
function metricsNow() {
  return [
    `node_cpu_seconds_total{cpu="0",mode="idle"} ${cpu}`,
    `node_vmstat_pswpin{service_type="db"} 10000000`,
    `node_disk_read_bytes_total{device="nvme1n1"} 0`,
  ].join('\n')
}
function prevRow() {
  if (prevAgeMs === null) return null
  return {
    detail: {
      sample: {
        at: Date.now() - prevAgeMs,
        v: {
          node_cpu_seconds_total: cpu - prevCpuDelta,
          node_vmstat_pswpin: 10000000 - swapPagesDelta,
          node_disk_read_bytes_total: 0,
          node_memory_SwapTotal_bytes: 0,
          node_memory_SwapFree_bytes: 0,
        },
      },
    },
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  global.fetch = fetchMock as unknown as typeof fetch
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://ref.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'k'
  delete process.env.OPS_SLACK_WEBHOOK_URL
  delete process.env.LEAD_SLACK_WEBHOOK_URL
  clock += 3 * 60 * 60 * 1000 // 테스트마다 3시간 뒤 — 함수 메모리의 60분 중복 억제가 다음 테스트로 새지 않게
  swapPagesDelta = 30_000_000 // 30분간 → 약 65MB/s — 기준(20MB/s) 초과
  prevAgeMs = PREV_AGE_MS
  prevCpuDelta = 1800
  fetchMock.mockImplementation(async (url: string) =>
    url.includes('/customer/v1/privileged/metrics')
      ? new Response(metricsNow())
      : new Response('ok')
  )
  queryRaw.mockResolvedValue([{ ok: 1 }])
  // 샘플 조회(where.detail.path)와 알림 이력 조회를 구분한다
  findFirst.mockImplementation(async (args: { where: { detail: { path: string[] } } }) =>
    args.where.detail.path[0] === 'sample' ? prevRow() : null
  )
  notify.mockResolvedValue(true)
})

let clock = Date.now()

// 재시도 대기는 가짜 타이머로 건너뛴다
async function run() {
  jest.useFakeTimers({ now: clock })
  try {
    // withCronRun 은 목에서 핸들러를 그대로 돌려주므로 반환값이 detail 객체다
    const p = GET(new NextRequest('http://localhost/api/cron/db-health')) as unknown as Promise<
      Record<string, unknown>
    >
    await jest.advanceTimersByTimeAsync(30_000)
    clock = Date.now()
    return await p
  } finally {
    jest.useRealTimers()
  }
}

test('기준 초과면 시스템 알림을 보내고 notified 를 남긴다', async () => {
  const detail = await run()
  expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({ text: expect.stringMatching(/DB/) })
  )
  expect(detail.notified).toBe(true)
  const metricsCall = fetchMock.mock.calls.find(([u]) => String(u).includes('metrics'))!
  expect(metricsCall[0]).toBe('https://ref.supabase.co/customer/v1/privileged/metrics')
})

test('정상(swap-in 약 4MB/s)이면 알림 없음 — 속도는 직전 샘플과의 실제 시각 차로 잰다', async () => {
  swapPagesDelta = 1_800_000 // 30분 → 약 3.9MB/s
  const detail = await run()
  expect(notify).not.toHaveBeenCalled()
  expect(detail.notified).toBe(false)
  expect(detail.swapInMBs as number).toBeCloseTo(3.9, 1)
  expect(detail.sample).toEqual(expect.objectContaining({ at: expect.any(Number) }))
  expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('metrics'))).toHaveLength(1)
})

test('직전 샘플이 없으면 속도 판정 없이 샘플만 남긴다', async () => {
  prevAgeMs = null
  const detail = await run()
  expect(notify).not.toHaveBeenCalled()
  expect(detail.problems).toEqual([])
  expect(detail.swapInMBs).toBeUndefined()
  expect(detail.sample).toBeDefined()
})

test('직전 샘플이 2주기보다 오래되면 비교하지 않는다', async () => {
  prevAgeMs = 3 * 60 * 60 * 1000
  const detail = await run()
  expect(notify).not.toHaveBeenCalled()
  expect(detail.swapInMBs).toBeUndefined()
})

test('카운터가 줄었으면(재시작) 알림 없이 속도를 계산하지 않는다', async () => {
  swapPagesDelta = -5_000_000
  const detail = await run()
  expect(notify).not.toHaveBeenCalled()
  expect(detail.swapInMBs).toBeUndefined()
  expect(detail.problems).toEqual([])
})

test('지표가 갱신되지 않으면(서버 정지) 경고', async () => {
  prevCpuDelta = 0
  swapPagesDelta = 0
  const detail = await run()
  expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({ text: expect.stringMatching(/지표/) })
  )
  expect(detail.notified).toBe(true)
})

test('지표 조회가 계속 실패하면 경고하고 샘플은 남기지 않는다', async () => {
  fetchMock.mockImplementation(async (url: string) =>
    url.includes('/customer/v1/privileged/metrics')
      ? new Response('err', { status: 503 })
      : new Response('ok')
  )
  const detail = await run()
  expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({ text: expect.stringMatching(/지표/) })
  )
  expect(detail.sample).toBeUndefined()
})

test('최근 60분 안에 이미 알렸으면 다시 보내지 않는다', async () => {
  findFirst.mockImplementation(async (args: { where: { detail: { path: string[] } } }) =>
    args.where.detail.path[0] === 'sample' ? prevRow() : { id: 'r1' }
  )
  const detail = await run()
  expect(notify).not.toHaveBeenCalled()
  expect(detail.deduped).toBe(true)
})

test('DB 가 죽어 시스템 알림이 실패하면 webhook 으로 보낸다', async () => {
  process.env.OPS_SLACK_WEBHOOK_URL = 'https://hooks.slack.test/x'
  queryRaw.mockRejectedValue(new Error('ECHECKOUTTIMEOUT'))
  findFirst.mockRejectedValue(new Error('ECHECKOUTTIMEOUT'))
  notify.mockResolvedValue(false)
  const detail = await run()
  const hook = fetchMock.mock.calls.find(([u]) => u === 'https://hooks.slack.test/x')
  expect(hook).toBeTruthy()
  expect(JSON.parse(hook![1].body).text).toMatch(/DB 응답 없음/)
  expect(detail.notified).toBe(true)
})

test('OPS 웹훅이 없으면 리드 알림 웹훅으로 보낸다', async () => {
  process.env.LEAD_SLACK_WEBHOOK_URL = 'https://hooks.slack.test/lead'
  notify.mockResolvedValue(false)
  const detail = await run()
  expect(fetchMock.mock.calls.some(([u]) => u === 'https://hooks.slack.test/lead')).toBe(true)
  expect(detail.notified).toBe(true)
})

test('DB 가 죽어 이력을 못 읽어도 60분 안 재알림은 함수 메모리로 막는다', async () => {
  process.env.OPS_SLACK_WEBHOOK_URL = 'https://hooks.slack.test/x'
  queryRaw.mockRejectedValue(new Error('down'))
  findFirst.mockRejectedValue(new Error('down'))
  notify.mockResolvedValue(false)
  await run()
  const second = await run() // 30분 뒤 다음 실행
  const hooks = fetchMock.mock.calls.filter(([u]) => u === 'https://hooks.slack.test/x')
  expect(hooks).toHaveLength(1)
  expect(second.deduped).toBe(true)
})

test('첫 지표 조회가 한 번 실패해도 재시도해서 오탐하지 않는다', async () => {
  swapPagesDelta = 1_800_000
  let failed = false
  fetchMock.mockImplementation(async (url: string) => {
    if (!url.includes('/customer/v1/privileged/metrics')) return new Response('ok')
    if (!failed) {
      failed = true
      return new Response('err', { status: 503 })
    }
    return new Response(metricsNow())
  })
  const detail = await run()
  expect(detail.problems).toEqual([])
  expect(notify).not.toHaveBeenCalled()
})
