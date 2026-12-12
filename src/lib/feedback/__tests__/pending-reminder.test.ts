/** @jest-environment node */
import { prisma } from '@/lib/prisma'
import { runFeedbackPendingReminder } from '../pending-reminder'

jest.mock('server-only', () => ({}))
jest.mock('@/lib/prisma', () => ({
  prisma: { userFeedback: { count: jest.fn(), findFirst: jest.fn() } },
}))

const p = prisma as unknown as {
  userFeedback: { count: jest.Mock; findFirst: jest.Mock }
}
const NOW = new Date('2026-12-13T00:15:00Z') // 09:15 KST
let fetchMock: jest.Mock
const sent = () => JSON.parse(fetchMock.mock.calls[0][1].body).text as string

beforeEach(() => {
  jest.clearAllMocks()
  fetchMock = jest.fn(async () => ({ ok: true }))
  global.fetch = fetchMock as never
  process.env.FEEDBACK_SLACK_WEBHOOK_URL = 'https://fb'
  delete process.env.LEAD_SLACK_WEBHOOK_URL
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
})

it('대상 조건: 접수·진행 중, 접수 후 24시간 이상, 보낸 답변 없음', async () => {
  p.userFeedback.count.mockResolvedValue(0)
  await runFeedbackPendingReminder(NOW)
  const where = p.userFeedback.count.mock.calls[0][0].where
  expect(where.status).toEqual({ in: ['NEW', 'IN_PROGRESS'] })
  expect(where.createdAt).toEqual({ lte: new Date('2026-12-12T00:15:00Z') })
  expect(where.replies).toEqual({ none: { status: 'SENT' } })
})

it('0건이면 보내지 않는다', async () => {
  p.userFeedback.count.mockResolvedValue(0)
  await expect(runFeedbackPendingReminder(NOW)).resolves.toEqual({ pending: 0, posted: false })
  expect(fetchMock).not.toHaveBeenCalled()
})

it('건수·가장 오래된 경과 일수·목록 링크만 보낸다', async () => {
  p.userFeedback.count.mockResolvedValue(3)
  p.userFeedback.findFirst.mockResolvedValue({ createdAt: new Date('2026-12-10T03:00:35Z') })
  await expect(runFeedbackPendingReminder(NOW)).resolves.toEqual({ pending: 3, posted: true })
  expect(fetchMock.mock.calls[0][0]).toBe('https://fb')
  const text = sent()
  expect(text).toContain('답변 대기 의견 3건')
  expect(text).toContain('접수 후 2일')
  expect(text).toContain('/admin/feedback')
  expect(text).not.toContain('/admin/feedback/')
  // 본문·작업 공간·이메일은 조회하지도 싣지도 않는다
  expect(p.userFeedback.findFirst.mock.calls[0][0].select).toEqual({ createdAt: true })
})

it('웹훅이 없으면 posted false, throw 없음', async () => {
  delete process.env.FEEDBACK_SLACK_WEBHOOK_URL
  p.userFeedback.count.mockResolvedValue(1)
  p.userFeedback.findFirst.mockResolvedValue({ createdAt: new Date('2026-12-11T00:00:00Z') })
  await expect(runFeedbackPendingReminder(NOW)).resolves.toEqual({ pending: 1, posted: false })
  expect(fetchMock).not.toHaveBeenCalled()
})

it('웹훅이 있는데 전송이 실패하면 throw', async () => {
  p.userFeedback.count.mockResolvedValue(1)
  p.userFeedback.findFirst.mockResolvedValue({ createdAt: new Date('2026-12-11T00:00:00Z') })
  fetchMock.mockResolvedValue({ ok: false, status: 500 })
  await expect(runFeedbackPendingReminder(NOW)).rejects.toThrow('Slack')
  fetchMock.mockRejectedValue(new Error('net'))
  await expect(runFeedbackPendingReminder(NOW)).rejects.toThrow('Slack')
})
