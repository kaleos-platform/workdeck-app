/** @jest-environment node */
import { subscribeLinkPath } from '../subscribe-link'
import { prisma } from '@/lib/prisma'
import { sendEmail } from '@/lib/email/send'
import { trialDday } from '@/components/billing/billing-shared'
import type { DeckAccess } from '../entitlement-core'
import {
  buildTrialNoticeEmail,
  pickTrialNotice,
  runTrialNoticeSweep,
  MAX_SEND_PER_RUN,
} from '../trial-notice'

jest.mock('server-only', () => ({}))
jest.mock('@/lib/prisma', () => ({
  prisma: {
    spaceDeckAccess: { findMany: jest.fn(), findUnique: jest.fn() },
    spaceSubscription: { findUnique: jest.fn() },
    deckInstance: { findFirst: jest.fn() },
    spaceMember: { findMany: jest.fn() },
    trialNoticeLog: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
  },
}))
jest.mock('@/lib/email/send', () => {
  const actual = jest.requireActual('@/lib/email/send')
  return { ...actual, sendEmail: jest.fn(async () => true) }
})

// ─── pickTrialNotice ───────────────────────────────────────────────────────────

const LOCKED: DeckAccess = { allowed: false, reason: 'LOCKED' }
const TRIAL: DeckAccess = { allowed: true, reason: 'TRIAL' }
const kst = (iso: string) => new Date(`${iso}+09:00`)
const END = kst('2026-12-04T00:00:00') // 어드민 경로 — 마지막 이용일 12/03
const MID_END = kst('2026-12-04T15:00:00') // 시작 경로 — 하루 중간 종료

function pick(over: Partial<Parameters<typeof pickTrialNotice>[0]> & { now: Date }) {
  const trialEndsAt = over.trialEndsAt ?? END
  return pickTrialNotice({
    trialEndsAt,
    accessAtTrialEnd: LOCKED,
    accessNow: over.now < trialEndsAt ? TRIAL : LOCKED,
    hasLiveItem: false,
    hasActiveInstance: true,
    ...over,
  })
}

describe('pickTrialNotice', () => {
  test.each([
    ['11/29(남은 4일)', '2026-11-29T09:30:00', null],
    ['11/30(3일)', '2026-11-30T09:30:00', 'ENDING_SOON'],
    ['12/01(2일)', '2026-12-01T09:30:00', 'ENDING_SOON'],
    ['12/02(1일)', '2026-12-02T09:30:00', 'ENDING_SOON'],
    ['12/03(마지막 날=0일)', '2026-12-03T09:30:00', null],
  ])('종료 전 %s → %s', (_l, now, expected) => {
    expect(pick({ now: kst(now) })).toBe(expected)
  })

  test.each([
    ['끝난 지 1시간', '2026-12-04T01:00:00', 'ENDED'],
    ['끝난 지 6일', '2026-12-10T00:00:00', 'ENDED'],
    ['끝난 지 8일', '2026-12-12T00:00:00', null],
  ])('종료 후 %s → %s', (_l, now, expected) => {
    expect(pick({ now: kst(now) })).toBe(expected)
  })

  test.each(['GRACE', 'EXEMPT', 'PAUSED', 'FREE_BETA', 'SUBSCRIBED'] as const)(
    '잠기지 않는 판정(%s)이면 안내하지 않는다',
    (reason) => {
      const open: DeckAccess = { allowed: true, reason }
      expect(pick({ now: kst('2026-12-01T09:30:00'), accessAtTrialEnd: open })).toBeNull()
      expect(pick({ now: kst('2026-12-05T09:30:00'), accessNow: open })).toBeNull()
    }
  )

  test('끝나지 않은 구독·예약 아이템이 있거나 활성 DeckInstance 가 없으면 안내하지 않는다', () => {
    expect(pick({ now: kst('2026-12-01T09:30:00'), hasLiveItem: true })).toBeNull()
    expect(pick({ now: kst('2026-12-05T09:30:00'), hasLiveItem: true })).toBeNull()
    expect(pick({ now: kst('2026-12-01T09:30:00'), hasActiveInstance: false })).toBeNull()
  })

  test.each([END, MID_END])('남은 날 계산이 화면 D-Day(trialDday)와 같다 (%s)', (end) => {
    for (const now of ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03']) {
      const at = kst(`${now}T09:30:00`)
      const label = trialDday(end.toISOString(), at)?.label
      const days = label === 'D-Day' ? 0 : Number(label?.slice(2))
      expect(pick({ trialEndsAt: end, now: at }) === 'ENDING_SOON').toBe(days >= 1 && days <= 3)
    }
  })
})

// ─── 메일 빌더 ─────────────────────────────────────────────────────────────────

describe('buildTrialNoticeEmail', () => {
  const base = {
    deckName: '재무 <관리>',
    spaceName: '"A&B" 상점',
    trialEndsAt: END,
    url: `https://app.workdeck.work${subscribeLinkPath('finance', 'sp_1')}`,
  }

  test('공간명·업무명은 escape 되고 링크에 subscribe 가 들어간다', () => {
    const { html, text } = buildTrialNoticeEmail({ kind: 'ENDING_SOON', ...base })
    expect(html).not.toContain('<관리>')
    expect(html).toContain('재무 &lt;관리&gt;')
    expect(html).toContain('subscribe=finance')
    expect(text).toContain('subscribe=finance')
    expect(html).toContain('space=sp_1')
    expect(text).toContain('space=sp_1')
  })

  test('종료 예정: 00:00 종료는 까지, 첫 결제·이용 중단·파기 문구, 문의 처, 가격 없음', () => {
    const { subject, html, text } = buildTrialNoticeEmail({ kind: 'ENDING_SOON', ...base })
    expect(subject).toContain('12월 3일까지')
    expect(text).toContain('12월 3일까지 이용할 수 있습니다')
    expect(text).toContain('첫 결제는 12월 4일에 진행됩니다')
    expect(text).toContain('구독하지 않으면 12월 4일부터 이 업무를 이용할 수 없고, 입력한 데이터는')
    expect(text).toContain('1월 3일까지 30일간 보관한 뒤 삭제합니다')
    expect(html).toContain('cs@workdeck.work')
    expect(text).not.toMatch(/원|₩/)
  })

  test('하루 중간 종료는 시각을 표기하고 첫 결제일은 다음 날', () => {
    const { text } = buildTrialNoticeEmail({ kind: 'ENDING_SOON', ...base, trialEndsAt: MID_END })
    expect(text).toContain('12월 4일 15시까지')
    expect(text).toContain('12월 4일 15시부터')
    expect(text).toContain('첫 결제는 12월 5일에')
  })

  test('종료 메일: 마지막 이용일·파기 예정일 문구, 문의 처, now 와 무관한 고정 본문', () => {
    const a = buildTrialNoticeEmail({ kind: 'ENDED', ...base })
    expect(a.subject).toBe('[워크덱] 재무 <관리> 무료 체험이 종료되었습니다')
    expect(a.text).toContain(
      '재무 <관리> 무료 체험이 12월 3일에 종료되어, 지금은 이용할 수 없습니다.'
    )
    expect(a.text).toContain(
      '1월 3일까지 보관한 뒤 삭제합니다. 그 전에 구독하면 바로 이어서 쓸 수 있습니다.'
    )
    expect(a.text).toContain('체험 종료일: 12월 3일\n')
    expect(a.text).toContain('구독하고 계속 쓰기')
    expect(a.html).toContain(
      '입력한 데이터는 1월 3일까지 보관합니다. 구독하면 바로 이어서 쓸 수 있습니다.'
    )
    expect(a.html).toContain('cs@workdeck.work')
    expect(buildTrialNoticeEmail({ kind: 'ENDED', ...base })).toEqual(a)
    for (const kind of ['ENDING_SOON', 'ENDED'] as const) {
      const m = buildTrialNoticeEmail({ kind, ...base })
      expect(m.subject + m.text + m.html).not.toMatch(/잠김|잠겼|잠기|잠겨/)
    }
  })
})

// ─── 발송 처리 ─────────────────────────────────────────────────────────────────

const p = prisma as unknown as {
  spaceDeckAccess: { findMany: jest.Mock; findUnique: jest.Mock }
  spaceSubscription: { findUnique: jest.Mock }
  deckInstance: { findFirst: jest.Mock }
  spaceMember: { findMany: jest.Mock }
  trialNoticeLog: { findUnique: jest.Mock; create: jest.Mock; update: jest.Mock; delete: jest.Mock }
}
const send = sendEmail as jest.Mock
const NOW = kst('2026-12-01T09:30:00')

const product = {
  id: 'finance',
  name: '재무',
  pricingMode: 'SUBSCRIPTION',
  paidActivatedAt: null,
  isActive: true,
}
const access = (trialEndsAt: Date, exemptFlag = false) => ({
  trialEndsAt,
  exemptFlag,
  space: { name: '테스트 상점' },
  product,
})
const owners = (n = 1) =>
  Array.from({ length: n }, (_, i) => ({ userId: `u${i}`, user: { email: `o${i}@example.com` } }))

let logs: Set<string>
beforeEach(() => {
  jest.resetAllMocks()
  send.mockResolvedValue(true)
  logs = new Set()
  p.spaceDeckAccess.findMany.mockResolvedValue([{ spaceId: 's1', deckAppId: 'finance' }])
  p.spaceDeckAccess.findUnique.mockResolvedValue(access(END))
  p.spaceSubscription.findUnique.mockResolvedValue(null)
  p.deckInstance.findFirst.mockResolvedValue({ createdAt: kst('2026-11-20T00:00:00') })
  p.spaceMember.findMany.mockResolvedValue(owners())
  // 원장 — unique 키 문자열로 존재 여부만 흉내낸다
  const key = (w: { spaceId: string; kind: string; trialEndsAt: Date; userId: string }) =>
    `${w.spaceId}/${w.kind}/${w.trialEndsAt.getTime()}/${w.userId}`
  p.trialNoticeLog.findUnique.mockImplementation(async ({ where }) =>
    logs.has(key(where.spaceId_deckAppId_kind_trialEndsAt_userId)) ? { id: 'x' } : null
  )
  p.trialNoticeLog.create.mockImplementation(async ({ data }) => {
    const k = key(data)
    if (logs.has(k)) throw Object.assign(new Error('dup'), { code: 'P2002' })
    logs.add(k)
    return { id: k }
  })
  p.trialNoticeLog.delete.mockImplementation(async ({ where }) => {
    logs.delete(where.id)
  })
  p.trialNoticeLog.update.mockResolvedValue({})
})

const run = (over: { dryRun?: boolean; enabled?: boolean } = {}) =>
  runTrialNoticeSweep({ now: NOW, enabled: true, ...over })

describe('runTrialNoticeSweep', () => {
  test('스위치 꺼짐 → 0통, 원장 쓰기 없음, 후보 목록 없음', async () => {
    const r = await run({ enabled: false })
    expect(r).toMatchObject({ soon: 1, sent: 0, wouldSend: 1, failed: 0 })
    expect(r).not.toHaveProperty('candidates')
    expect(send).not.toHaveBeenCalled()
    expect(p.trialNoticeLog.create).not.toHaveBeenCalled()
  })

  test('dryRun → 보내지 않고 후보 목록만(이메일·userId 없음)', async () => {
    const r = await run({ dryRun: true })
    expect(send).not.toHaveBeenCalled()
    expect(p.trialNoticeLog.create).not.toHaveBeenCalled()
    expect(r).toMatchObject({
      wouldSend: 1,
      candidates: [
        { spaceName: '테스트 상점', deckAppId: 'finance', deckName: '재무', kind: 'ENDING_SOON' },
      ],
    })
    expect(JSON.stringify(r)).not.toMatch(/example\.com|u0/)
  })

  test('발송 → sentAt 기록, idempotencyKey, 두 번째 실행은 skipped', async () => {
    expect(await run()).toMatchObject({ sent: 1, failed: 0 })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0]).toMatchObject({
      to: 'o0@example.com',
      idempotencyKey: `trial-notice/ENDING_SOON/s1/finance/${END.getTime()}/u0`,
    })
    expect(p.trialNoticeLog.update).toHaveBeenCalledTimes(1)
    expect(await run()).toMatchObject({ sent: 0, skipped: 1, wouldSend: 0 })
    expect(send).toHaveBeenCalledTimes(1)
  })

  test('Resend 확정 거절 → 선점 행 삭제(다음 실행 재시도)', async () => {
    send.mockRejectedValue(new Error('resend 422'))
    expect(await run()).toMatchObject({ sent: 0, failed: 1 })
    expect(logs.size).toBe(0)
    send.mockResolvedValue(true)
    expect(await run()).toMatchObject({ sent: 1, failed: 0 })
  })

  test('키 없음(false) → 선점 행 삭제', async () => {
    send.mockResolvedValue(false)
    expect(await run()).toMatchObject({ sent: 0, failed: 1 })
    expect(logs.size).toBe(0)
  })

  test.each(['The operation was aborted due to timeout', 'resend 503', 'resend 409'])(
    '불확실(%s) → 행 유지, 다음 실행에서 재발송하지 않는다',
    async (message) => {
      send.mockRejectedValue(new Error(message))
      expect(await run()).toMatchObject({ sent: 0, failed: 1 })
      expect(logs.size).toBe(1)
      send.mockResolvedValue(true)
      expect(await run()).toMatchObject({ sent: 0, skipped: 1 })
      expect(send).toHaveBeenCalledTimes(1)
    }
  )

  test('발송 성공 후 sentAt 기록 실패 → 행 유지, failed', async () => {
    p.trialNoticeLog.update.mockRejectedValue(new Error('db down'))
    expect(await run()).toMatchObject({ failed: 1 })
    expect(logs.size).toBe(1)
    await run()
    expect(send).toHaveBeenCalledTimes(1)
  })

  test.each([
    ['종료일이 바뀜', access(kst('2026-12-20T00:00:00'))],
    ['면제가 생김', access(END, true)],
  ])('발송 직전 재판정: %s → 미발송, 선점 삭제', async (_l, changed) => {
    p.spaceDeckAccess.findUnique.mockResolvedValueOnce(access(END)).mockResolvedValue(changed)
    expect(await run()).toMatchObject({ sent: 0, skipped: 1, failed: 0 })
    expect(send).not.toHaveBeenCalled()
    expect(logs.size).toBe(0)
  })

  test('발송 직전 예약(구독 아이템)이 생기면 미발송', async () => {
    const sub = {
      status: 'ACTIVE',
      trialEndsAt: null,
      currentPeriodEnd: null,
      exemptFlag: false,
      items: [{ deckAppId: 'finance', status: 'ACTIVE' }],
    }
    p.spaceSubscription.findUnique.mockResolvedValueOnce(null).mockResolvedValue(sub)
    expect(await run()).toMatchObject({ sent: 0, skipped: 1 })
    expect(send).not.toHaveBeenCalled()
    expect(logs.size).toBe(0)
  })

  test('발송 예정이 상한을 넘으면 한 통도 보내지 않고 failed', async () => {
    p.spaceMember.findMany.mockResolvedValue(owners(MAX_SEND_PER_RUN + 1))
    expect(await run()).toMatchObject({ sent: 0, failed: 1, reason: 'cap-exceeded' })
    expect(send).not.toHaveBeenCalled()
    expect(p.trialNoticeLog.create).not.toHaveBeenCalled()
  })

  test('예약 결제 실패 경로: 예약 아이템 ENDED + 종료 6일 뒤 → ENDED 1통', async () => {
    const endedAt = kst('2026-11-25T00:00:00')
    p.spaceDeckAccess.findUnique.mockResolvedValue(access(endedAt))
    p.spaceSubscription.findUnique.mockResolvedValue({
      status: 'ACTIVE',
      trialEndsAt: null,
      currentPeriodEnd: null,
      exemptFlag: false,
      items: [{ deckAppId: 'finance', status: 'ENDED' }],
    })
    expect(await run()).toMatchObject({ ended: 1, soon: 0, sent: 1 })
    expect(send.mock.calls[0][0].idempotencyKey).toContain('trial-notice/ENDED/')
  })
})
