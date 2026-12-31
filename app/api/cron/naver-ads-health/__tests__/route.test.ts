/** @jest-environment node */
import { NextRequest } from 'next/server'
import { GET } from '../route'
import { loadSpaceCredentialConfig } from '@/lib/agent/integrations/space-credential'
import { addDays, kstToday, REPORT_TYPES, ymdToDate, type ReportType } from '@/lib/naver-ads/plan'
import { prisma } from '@/lib/prisma'
import { sendSystemNotification } from '@/lib/slack/send-notification'

jest.mock('@/lib/cron/with-cron-run', () => ({
  withCronRun: (_path: string, handler: (r: unknown) => Promise<Record<string, unknown>>) =>
    handler,
}))
jest.mock('@/lib/prisma', () => ({
  prisma: {
    deckInstance: { findMany: jest.fn() },
    naverAdCollectionLog: { findMany: jest.fn() },
    naverAdAccountState: { findMany: jest.fn() },
  },
}))
jest.mock('@/lib/agent/integrations/space-credential', () => ({
  loadSpaceCredentialConfig: jest.fn(),
}))
jest.mock('@/lib/slack/send-notification', () => ({ sendSystemNotification: jest.fn() }))

const instances = prisma.deckInstance.findMany as unknown as jest.Mock
const findLogs = prisma.naverAdCollectionLog.findMany as unknown as jest.Mock
const findStates = prisma.naverAdAccountState.findMany as unknown as jest.Mock
const loadConfig = loadSpaceCredentialConfig as unknown as jest.Mock
const notify = sendSystemNotification as unknown as jest.Mock

let today: string
let yesterday: string
const DAY_MS = 24 * 3600_000
const ago = (days: number) => new Date(Date.now() - days * DAY_MS)

const log = (
  customerId: string,
  reportType: ReportType,
  date = yesterday,
  status = 'NONE',
  spaceId = 'sp1'
) => ({
  spaceId,
  customerId,
  reportType,
  date: ymdToDate(date),
  status,
  fetchedAt: new Date(),
})
const healthy = (customerId: string, spaceId = 'sp1') =>
  REPORT_TYPES.map((t) => log(customerId, t, yesterday, 'OK', spaceId))

function givenLogs(logs: ReturnType<typeof log>[]) {
  findLogs.mockImplementation(async (args: { where: { spaceId: string } }) =>
    logs.filter((l) => l.spaceId === args.where.spaceId)
  )
}

const run = () =>
  (GET as unknown as (r: NextRequest) => Promise<Record<string, unknown>>)(
    new NextRequest('http://x/api/cron/naver-ads-health')
  )
const sentText = () => notify.mock.calls[0][0].text as string

beforeEach(() => {
  jest.clearAllMocks()
  today = kstToday(new Date())
  yesterday = addDays(today, -1)
  instances.mockResolvedValue([{ spaceId: 'sp1', space: { name: '에이엠엘' } }])
  loadConfig.mockResolvedValue({ customers: { a: '111', b: '222' } })
  givenLogs([...healthy('111'), ...healthy('222')])
  findStates.mockResolvedValue([])
  notify.mockResolvedValue(true)
})

it('어제 일지가 다 있으면 알리지 않는다', async () => {
  givenLogs(['111', '222'].flatMap((id) => REPORT_TYPES.map((t) => log(id, t))))
  findStates.mockResolvedValue([
    { customerId: '111', backfillDoneAt: ago(1), backfillStartedAt: ago(10) },
    { customerId: '222', backfillDoneAt: ago(1), backfillStartedAt: ago(10) },
  ])
  expect(await run()).toEqual({ spaces: 1, alerts: [], notified: false })
  expect(notify).not.toHaveBeenCalled()
})

it('어제 일지가 없으면 한 번 알린다', async () => {
  givenLogs([])
  const detail = await run()
  expect(detail.notified).toBe(true)
  expect(notify).toHaveBeenCalledTimes(1)
  expect(sentText()).toContain('네이버 광고 수집')
  expect(sentText()).toContain('에이엠엘')
  expect(sentText()).toContain('111')
  expect(sentText()).toContain('어제 치를 받지 못했습니다')
  expect(sentText().endsWith('검색어 전환은 45일 뒤 사라집니다')).toBe(true)
  expect(notify.mock.calls[0][0]).not.toHaveProperty('spaceId')
})

it('이틀 연속 FAILED 면 알린다', async () => {
  givenLogs([
    ...healthy('111').filter((l) => l.reportType !== 'AD_CONVERSION'),
    log('111', 'AD_CONVERSION', yesterday, 'FAILED'),
    log('111', 'AD_CONVERSION', addDays(yesterday, -1), 'FAILED'),
    ...healthy('222'),
  ])
  const detail = await run()
  expect(detail.alerts).toEqual([
    { spaceId: 'sp1', customerId: '111', reportType: 'AD_CONVERSION', kind: 'FAILED_2D' },
  ])
  expect(sentText()).toContain('이틀 연속 실패')
  expect(findLogs.mock.calls[0][0].where.OR).toContainEqual({
    date: { gte: ymdToDate(addDays(today, -2)) },
  })
})

it('보관 종료가 가까운 미수집 백필 항목을 알린다', async () => {
  givenLogs([
    ...healthy('111'),
    ...healthy('222'),
    log('111', 'SHOPPINGKEYWORD_CONVERSION_DETAIL', addDays(today, -38), 'FAILED'),
  ])
  const detail = await run()
  expect(detail.alerts).toEqual([
    {
      spaceId: 'sp1',
      customerId: '111',
      reportType: 'SHOPPINGKEYWORD_CONVERSION_DETAIL',
      kind: 'EXPIRING',
      count: 1,
    },
  ])
  expect(sentText()).toContain('1건이 7일 안에 네이버 보관 기간을 넘깁니다')
  expect(findLogs.mock.calls[0][0].where.OR).toContainEqual({
    status: { in: ['PENDING', 'FAILED'] },
    date: { gte: ymdToDate(addDays(today, -365)) },
  })
})

it('매일 수집은 되는데 백필 등록이 사흘째 실패하면 알린다', async () => {
  findStates.mockResolvedValue([
    { customerId: '111', backfillDoneAt: null, backfillStartedAt: ago(3) },
    { customerId: '222', backfillDoneAt: null, backfillStartedAt: ago(1) },
  ])
  const detail = await run()
  expect(detail.alerts).toEqual([{ spaceId: 'sp1', customerId: '111', kind: 'BACKFILL_STUCK' }])
  expect(sentText()).toContain('지난 데이터 등록이 이틀째 끝나지 않았습니다')
  expect(notify).toHaveBeenCalledTimes(1)
})

it('백필 시작 시각이 없으면 알리지 않는다', async () => {
  findStates.mockResolvedValue([
    { customerId: '111', backfillDoneAt: null, backfillStartedAt: null },
  ])
  expect(await run()).toMatchObject({ alerts: [], notified: false })
})

it('대상 Space 가 없으면 조용히 끝난다', async () => {
  instances.mockResolvedValue([])
  expect(await run()).toEqual({ spaces: 0, alerts: [], notified: false })
  expect(notify).not.toHaveBeenCalled()
})

it('자격증명이 없는 Space 는 NO_CREDENTIAL 로 알린다', async () => {
  loadConfig.mockRejectedValue(new Error('naver-searchad 자격증명이 등록되지 않았습니다'))
  const detail = await run()
  expect(detail.alerts).toEqual([{ spaceId: 'sp1', kind: 'NO_CREDENTIAL' }])
  expect(notify).toHaveBeenCalledTimes(1)
  expect(sentText()).toContain('에이엠엘')
})

it.each([[{}], [{ a: '' }]])('계정 목록이 비면(%j) NO_CREDENTIAL 로 알린다', async (customers) => {
  loadConfig.mockResolvedValue({ customers })
  const detail = await run()
  expect(detail.alerts).toEqual([{ spaceId: 'sp1', kind: 'NO_CREDENTIAL' }])
  expect(findLogs).not.toHaveBeenCalled()
})

it('판정은 Space 별이다 — 같은 계정 id 라도 다른 Space 일지를 섞지 않는다', async () => {
  instances.mockResolvedValue([
    { spaceId: 'sp1', space: { name: '에이엠엘' } },
    { spaceId: 'sp2', space: { name: '크림드' } },
  ])
  loadConfig.mockResolvedValue({ customers: { a: '111' } })
  givenLogs(healthy('111', 'sp1'))
  const detail = await run()
  const alerts = detail.alerts as { spaceId: string; kind: string }[]
  expect(alerts.map((a) => `${a.spaceId} ${a.kind}`)).toEqual([
    'sp2 MISSING',
    'sp2 MISSING',
    'sp2 MISSING',
  ])
  expect(notify).toHaveBeenCalledTimes(1)
  expect(sentText()).not.toContain('에이엠엘')
})

it('발송에 실패하면 notified false 로 남긴다', async () => {
  givenLogs([])
  notify.mockResolvedValue(false)
  expect((await run()).notified).toBe(false)
})
