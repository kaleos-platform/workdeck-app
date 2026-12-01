/** @jest-environment node */
import { prisma } from '@/lib/prisma'
import { writeAuditLog } from '@/lib/admin/auth'
import { sendEmail } from '@/lib/email/send'
import { sendLeadInvite } from '../lead-invite-send'

jest.mock('@/lib/admin/auth', () => ({ writeAuditLog: jest.fn() }))
jest.mock('@/lib/email/send', () => ({ sendEmail: jest.fn() }))
jest.mock('@/lib/marketing/lead-signup', () => {
  const actual = jest.requireActual('@/lib/marketing/lead-signup')
  return { ...actual, leadSignupUrl: (id: string) => `https://app.test/signup?lead=${id}.signed` }
})
jest.mock('@/lib/prisma', () => {
  const p = {
    marketingLead: { findUnique: jest.fn(), findFirst: jest.fn(), updateMany: jest.fn() },
    $transaction: jest.fn(),
  }
  p.$transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(p))
  return { prisma: p }
})

const lead = { id: 'lead-1', email: 'Person@Example.com', status: 'NEW' }
const run = (via?: 'slack') =>
  sendLeadInvite({ leadId: 'lead-1', actorUserId: 'op', message: '', via })

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(prisma.marketingLead.findUnique).mockResolvedValue(lead as never)
  jest.mocked(prisma.marketingLead.findFirst).mockResolvedValue(lead as never)
  jest.mocked(prisma.marketingLead.updateMany).mockResolvedValue({ count: 1 })
  jest.mocked(sendEmail).mockResolvedValue(true)
})

it('발송 성공 — sent, 메일 1통, 감사 로그 meta 없음(어드민 경로)', async () => {
  expect(await run()).toEqual({ kind: 'sent' })
  expect(sendEmail).toHaveBeenCalledTimes(1)
  expect(writeAuditLog).toHaveBeenCalledWith(
    'op',
    'marketingLead.sendInvite',
    'marketingLead',
    'lead-1',
    undefined,
    expect.anything()
  )
})

it('Slack 경로는 감사 로그 meta 에 via: slack', async () => {
  await run('slack')
  expect(writeAuditLog).toHaveBeenCalledWith(
    'op',
    'marketingLead.sendInvite',
    'marketingLead',
    'lead-1',
    { via: 'slack' },
    expect.anything()
  )
})

it('오늘 이미 invitedAt 이 있으면 alreadySent, 메일 없음', async () => {
  jest
    .mocked(prisma.marketingLead.findFirst)
    .mockResolvedValue({ ...lead, invitedAt: new Date() } as never)
  expect(await run()).toEqual({ kind: 'alreadySent' })
  expect(sendEmail).not.toHaveBeenCalled()
})

it('claim 을 못 얻으면 alreadySent, 감사 로그 없음', async () => {
  jest.mocked(prisma.marketingLead.updateMany).mockResolvedValue({ count: 0 })
  expect(await run()).toEqual({ kind: 'alreadySent' })
  expect(writeAuditLog).not.toHaveBeenCalled()
})

it('종료·없는 신청', async () => {
  jest
    .mocked(prisma.marketingLead.findUnique)
    .mockResolvedValueOnce({ ...lead, status: 'DROPPED' } as never)
  expect(await run()).toEqual({ kind: 'dropped' })
  jest.mocked(prisma.marketingLead.findUnique).mockResolvedValueOnce(null)
  expect(await run()).toEqual({ kind: 'notFound' })
  expect(sendEmail).not.toHaveBeenCalled()
})

it('Resend 409 → conflict, 발송 실패 → mailFailed, 설정 없음 → mailDisabled', async () => {
  jest.mocked(sendEmail).mockRejectedValueOnce(new Error('resend 409'))
  expect(await run()).toEqual({ kind: 'conflict' })
  jest.mocked(sendEmail).mockRejectedValueOnce(new Error('resend 500'))
  expect(await run()).toEqual({ kind: 'mailFailed' })
  jest.mocked(sendEmail).mockResolvedValueOnce(false)
  expect(await run()).toEqual({ kind: 'mailDisabled' })
  expect(prisma.marketingLead.updateMany).not.toHaveBeenCalled()
})

it('발송 후 DB 실패 → recordFailed', async () => {
  jest.mocked(prisma.marketingLead.updateMany).mockRejectedValueOnce(new Error('db'))
  expect(await run()).toEqual({ kind: 'recordFailed' })
})
