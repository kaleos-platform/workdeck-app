/** @jest-environment node */
import { prisma } from '@/lib/prisma'
import { writeAuditLog } from '@/lib/admin/auth'
import { sendEmail } from '@/lib/email/send'
import { sendLeadInvite } from '../lead-invite-send'
import { leadSignupUrl } from '../lead-signup'

jest.mock('server-only', () => ({}))
jest.mock('@/lib/admin/auth', () => ({ writeAuditLog: jest.fn() }))
jest.mock('@/lib/email/send', () => ({ sendEmail: jest.fn() }))
jest.mock('@/lib/marketing/lead-signup', () => {
  const actual = jest.requireActual('@/lib/marketing/lead-signup')
  return {
    ...actual,
    leadSignupUrl: jest.fn(
      (lead: { id: string }) => `https://app.test/signup?lead=${lead.id}.signed`
    ),
  }
})
jest.mock('@/lib/prisma', () => {
  const p = {
    marketingLead: { findUnique: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
    billingDeckProduct: { findMany: jest.fn() },
    user: { findFirst: jest.fn() },
    $transaction: jest.fn(),
  }
  p.$transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(p))
  return { prisma: p }
})

const lead = { id: 'lead-1', email: 'Person@Example.com', status: 'NEW', deck: 'recruiting' }
const run = (via?: 'slack') =>
  sendLeadInvite({ leadId: 'lead-1', actorUserId: 'op', message: '', via })

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(prisma.marketingLead.findUnique).mockResolvedValue(lead as never)
  jest.mocked(prisma.marketingLead.findMany).mockResolvedValue([lead] as never)
  jest.mocked(prisma.billingDeckProduct.findMany).mockResolvedValue([{ id: 'recruiting' }] as never)
  jest.mocked(prisma.marketingLead.updateMany).mockResolvedValue({ count: 1 })
  jest.mocked(prisma.user.findFirst).mockResolvedValue(null)
  jest.mocked(sendEmail).mockResolvedValue(true)
})

it('발송 성공 — sent, 메일 1통, 신청 상태는 바꾸지 않음, 감사 로그 meta 없음(어드민 경로)', async () => {
  expect(await run()).toEqual({ kind: 'sent' })
  expect(sendEmail).toHaveBeenCalledTimes(1)
  for (const [arg] of jest.mocked(prisma.marketingLead.updateMany).mock.calls) {
    expect(JSON.stringify(arg)).not.toContain('CONTACTED')
    expect(arg.data).not.toHaveProperty('status')
  }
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
    .mocked(prisma.marketingLead.findMany)
    .mockResolvedValue([{ ...lead, invitedAt: new Date() }] as never)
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

const linkOf = () => jest.mocked(sendEmail).mock.calls[0][0].text

it('준비중 업무 신청만 있으면 notReleased, 메일 없음', async () => {
  jest.mocked(prisma.billingDeckProduct.findMany).mockResolvedValue([])
  expect(await run()).toEqual({ kind: 'notReleased' })
  expect(sendEmail).not.toHaveBeenCalled()
  expect(prisma.marketingLead.updateMany).not.toHaveBeenCalled()
})

it('준비중 첫 리드 + 공개 후속 리드 → 공개 리드 링크', async () => {
  jest
    .mocked(prisma.marketingLead.findMany)
    .mockResolvedValue([
      { id: 'lead-0', email: 'person@example.com', status: 'NEW', deck: 'soon' },
      lead,
    ] as never)
  expect(await run()).toEqual({ kind: 'sent' })
  expect(linkOf()).toContain('lead=lead-1.signed')
  expect(linkOf()).not.toContain('lead-0')
  expect(jest.mocked(prisma.marketingLead.updateMany).mock.calls[0][0].where).toMatchObject({
    id: 'lead-1',
  })
})

it('오늘 링크 대상이 바뀌어도(앞 리드만 invitedAt 오늘) alreadySent, 메일 없음', async () => {
  jest.mocked(prisma.marketingLead.findMany).mockResolvedValue([
    { ...lead, id: 'lead-0', deck: 'finance', invitedAt: new Date() },
    { ...lead, invitedAt: null },
  ] as never)
  expect(await run()).toEqual({ kind: 'alreadySent' })
  expect(sendEmail).not.toHaveBeenCalled()
})

it('DROPPED 첫 리드 + 공개 후속 리드 → 후속 리드 링크', async () => {
  // DROPPED 는 조회 조건(status != DROPPED)에서 빠지므로 후속 리드만 돌아온다
  jest.mocked(prisma.marketingLead.findMany).mockResolvedValue([lead] as never)
  expect(await run()).toEqual({ kind: 'sent' })
  expect(linkOf()).toContain('lead=lead-1.signed')
  expect(jest.mocked(prisma.marketingLead.findMany).mock.calls[0][0]?.where).toMatchObject({
    status: { not: 'DROPPED' },
  })
})

it('같은 주소 활성 리드가 없으면 dropped', async () => {
  jest.mocked(prisma.marketingLead.findMany).mockResolvedValue([])
  expect(await run()).toEqual({ kind: 'dropped' })
  expect(sendEmail).not.toHaveBeenCalled()
})

it('공개 업무 조회가 실패하면 예외 — 메일 미발송', async () => {
  jest.mocked(prisma.billingDeckProduct.findMany).mockRejectedValue(new Error('db'))
  await expect(run()).rejects.toThrow('db')
  expect(sendEmail).not.toHaveBeenCalled()
})

describe('준비중 업무 신청만 있는 주소', () => {
  const soon = { id: 'lead-s', email: 'person@example.com', status: 'NEW', deck: 'finance' }
  beforeEach(() => {
    jest.mocked(prisma.marketingLead.findMany).mockResolvedValue([soon] as never)
  })
  it('미가입이면 발송하고 본문에 운영 중 업무 안내가 들어간다', async () => {
    expect(await run()).toEqual({ kind: 'sent' })
    const arg = jest.mocked(sendEmail).mock.calls[0][0]
    const notice =
      '신청하신 업무는 아직 준비중이에요. 지금 가입하시면 운영 중인 업무(모집 관리)를 바로 이용할 수 있어요.'
    expect(arg.html).toContain(notice)
    expect(arg.text).toContain(notice)
    expect(arg.text).toContain('lead=lead-s.signed')
  })
  it('같은 이메일 User 가 있으면 alreadyJoined, 메일 없음', async () => {
    jest.mocked(prisma.user.findFirst).mockResolvedValue({ id: 'u' } as never)
    expect(await run()).toEqual({ kind: 'alreadyJoined' })
    expect(sendEmail).not.toHaveBeenCalled()
  })
  it('운영 중 업무가 0개면 notReleased', async () => {
    jest.mocked(prisma.billingDeckProduct.findMany).mockResolvedValue([])
    expect(await run()).toEqual({ kind: 'notReleased' })
    expect(sendEmail).not.toHaveBeenCalled()
  })
  it('공개 업무 리드가 있어도 가입자면 alreadyJoined, 메일 없음', async () => {
    jest.mocked(prisma.marketingLead.findMany).mockResolvedValue([soon, lead] as never)
    jest.mocked(prisma.user.findFirst).mockResolvedValue({ id: 'u' } as never)
    expect(await run()).toEqual({ kind: 'alreadyJoined' })
    expect(sendEmail).not.toHaveBeenCalled()
  })
  it('공개 업무 리드가 있고 미가입이면 발송, 안내 문구 없음', async () => {
    jest.mocked(prisma.marketingLead.findMany).mockResolvedValue([soon, lead] as never)
    expect(await run()).toEqual({ kind: 'sent' })
    expect(jest.mocked(sendEmail).mock.calls[0][0].html).not.toContain('아직 준비중이에요')
  })
})

it('링크 iat 기준 시각과 invitedAt 이 같은 now 다(같은 KST 날짜)', async () => {
  expect(await run()).toEqual({ kind: 'sent' })
  const signedAt = jest.mocked(leadSignupUrl).mock.calls[0][2] as Date
  const recorded = jest.mocked(prisma.marketingLead.updateMany).mock.calls[0][0].data.invitedAt
  expect(signedAt).toBeInstanceOf(Date)
  expect(recorded).toBe(signedAt)
})

it('신청자 본인 재발송(actor 없음)은 invitedBy self, 감사 로그 없음', async () => {
  expect(await sendLeadInvite({ leadId: 'lead-1', message: '' })).toEqual({ kind: 'sent' })
  expect(writeAuditLog).not.toHaveBeenCalled()
  expect(jest.mocked(prisma.marketingLead.updateMany).mock.calls[0][0].data.invitedBy).toBe('self')
})

it('감사 로그 meta·콘솔에 링크·토큰이 들어가지 않는다', async () => {
  const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
  await run('slack')
  expect(JSON.stringify([jest.mocked(writeAuditLog).mock.calls, spy.mock.calls])).not.toMatch(
    /signup\?lead|\.signed/
  )
  spy.mockRestore()
})
