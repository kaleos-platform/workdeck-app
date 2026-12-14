import { judge, judgeNotice, noticeDates, purgeAt, type PurgeJudgeInput } from '../data-purge-core'
import { purgeEligibleAt } from '../trial-days'

const trialEndsAt = new Date('2026-12-04T00:00:00+09:00') // 보관 종료 2027-01-04 00:00 KST
const eligibleAt = purgeEligibleAt(trialEndsAt)
const day = (ms: number) => ms * 86400000

const base = (over: Partial<PurgeJudgeInput> = {}): PurgeJudgeInput => ({
  now: new Date(eligibleAt.getTime() + day(1)),
  deckAppId: 'recruiting',
  trialEndsAt,
  locked: true,
  hasPurger: true,
  noticeSentAt: new Date(eligibleAt.getTime() - day(7)),
  hasReservedItem: false,
  charges: [],
  migrationJobStatuses: [],
  ...over,
})

const reason = (input: PurgeJudgeInput) => {
  const r = judge(input)
  return r.eligible ? 'eligible' : r.reason
}

describe('judge', () => {
  test('조건을 모두 만족하면 대상', () => {
    expect(reason(base())).toBe('eligible')
  })
  test('not_locked: 체험 이력 없음·잠기지 않음', () => {
    expect(reason(base({ locked: false }))).toBe('not_locked')
    expect(reason(base({ trialEndsAt: null }))).toBe('not_locked')
  })
  test('no_purger', () => expect(reason(base({ hasPurger: false }))).toBe('no_purger'))
  test('reserved: 예약 아이템', () =>
    expect(reason(base({ hasReservedItem: true }))).toBe('reserved'))
  test('charge_pending: 진행 중 청구', () =>
    expect(
      reason(base({ charges: [{ status: 'PENDING', paymentKey: null, breakdown: [] }] }))
    ).toBe('charge_pending'))
  test('paid_before: FAILED 외 상태나 paymentKey 가 있으면 이 업무 포함 청구를 이력으로 본다', () => {
    const line = [{ deckAppId: 'recruiting', price: 1, type: 'DECK' }]
    for (const status of ['PAID', 'CANCELED', 'REFUNDED'])
      expect(reason(base({ charges: [{ status, paymentKey: null, breakdown: line }] }))).toBe(
        'paid_before'
      )
    expect(
      reason(base({ charges: [{ status: 'FAILED', paymentKey: 'k', breakdown: line }] }))
    ).toBe('paid_before')
  })
  test('결제 실패(paymentKey 없음)·다른 업무 청구는 이력이 아니다', () => {
    const line = [{ deckAppId: 'recruiting' }]
    expect(
      reason(base({ charges: [{ status: 'FAILED', paymentKey: null, breakdown: line }] }))
    ).toBe('eligible')
    expect(
      reason(
        base({
          charges: [{ status: 'PAID', paymentKey: 'k', breakdown: [{ deckAppId: 'finance' }] }],
        })
      )
    ).toBe('eligible')
  })
  test('manual_review: breakdown 을 읽을 수 없는 청구', () => {
    expect(reason(base({ charges: [{ status: 'PAID', paymentKey: 'k', breakdown: {} }] }))).toBe(
      'manual_review'
    )
    expect(
      reason(base({ charges: [{ status: 'PAID', paymentKey: 'k', breakdown: [{ price: 1 }] }] }))
    ).toBe('manual_review')
    // 실패·키 없음 청구는 읽지 않는다
    expect(reason(base({ charges: [{ status: 'FAILED', paymentKey: null, breakdown: {} }] }))).toBe(
      'eligible'
    )
  })
  test('migration_in_progress: 종료 상태가 아닌 이전 작업', () => {
    expect(reason(base({ migrationJobStatuses: ['DONE', 'PLANNED'] }))).toBe(
      'migration_in_progress'
    )
    expect(reason(base({ migrationJobStatuses: ['DONE', 'HELD', 'FAILED', 'GRANT_MANUAL'] }))).toBe(
      'eligible'
    )
  })
  test('not_due: 보관 기간 안', () =>
    expect(reason(base({ now: new Date(eligibleAt.getTime() - 1) }))).toBe('not_due'))
  test('notice_pending: 안내 없음·발송 후 7일 안', () => {
    expect(reason(base({ noticeSentAt: null }))).toBe('notice_pending')
    const sent = new Date(eligibleAt.getTime() + day(1))
    expect(reason(base({ noticeSentAt: sent, now: new Date(sent.getTime() + day(7) - 1) }))).toBe(
      'notice_pending'
    )
    expect(reason(base({ noticeSentAt: sent, now: new Date(sent.getTime() + day(7)) }))).toBe(
      'eligible'
    )
  })
  test('owner_withdrawing: 소유자 전원이 탈퇴 중이면 다른 조건이 충족돼도 대상이 아니다', () => {
    expect(reason(base({ ownerWithdrawing: true }))).toBe('owner_withdrawing')
    expect(reason(base({ ownerWithdrawing: false }))).toBe('eligible')
  })
  test('owner_withdrawing: 승인된 원장 실행 단계에서도 막는다', () => {
    expect(
      reason(base({ ownerWithdrawing: true, approval: { status: 'APPROVED', trialEndsAt } }))
    ).toBe('owner_withdrawing')
  })
  test('실행 단계: 승인 상태·스냅샷', () => {
    expect(reason(base({ approval: { status: 'PENDING_APPROVAL', trialEndsAt } }))).toBe(
      'not_approved'
    )
    expect(reason(base({ approval: { status: 'APPROVED', trialEndsAt } }))).toBe('eligible')
    expect(reason(base({ approval: { status: 'RUNNING', trialEndsAt } }))).toBe('eligible')
    expect(
      reason(
        base({
          approval: { status: 'APPROVED', trialEndsAt: new Date(trialEndsAt.getTime() + day(7)) },
        })
      )
    ).toBe('trial_changed')
  })
})

describe('안내 시점 3종(plan §3)', () => {
  const noticeInput = (now: Date) => {
    const { noticeSentAt: _unused, approval: _a, ...rest } = base({ now })
    return rest
  }
  test('D-7 이전에는 안내 보류, 그 시각부터 가능(기한 경과 불필요)', () => {
    expect(judgeNotice(noticeInput(new Date(eligibleAt.getTime() - day(7) - 1)))).toEqual({
      noticeDue: false,
      reason: 'not_due',
    })
    expect(judgeNotice(noticeInput(new Date(eligibleAt.getTime() - day(7))))).toEqual({
      noticeDue: true,
    })
  })
  test('소유자가 탈퇴 중이면 안내도 보내지 않는다', () => {
    expect(judgeNotice({ ...noticeInput(eligibleAt), ownerWithdrawing: true })).toEqual({
      noticeDue: false,
      reason: 'owner_withdrawing',
    })
  })
  test('안내도 구조 조건을 따른다', () => {
    expect(judgeNotice({ ...noticeInput(eligibleAt), locked: false })).toEqual({
      noticeDue: false,
      reason: 'not_locked',
    })
  })
  test('ⓐ 정상(D-7 당일 발송) → 파기 가능은 같은 KST 날(1/4) 안, 메일 날짜 1/4·1/3', () => {
    const now = new Date(eligibleAt.getTime() - day(7) + 9.5 * 3600_000)
    // 발송 시각이 자정 이후라 발송+7일이 기한(1/4 00:00)보다 늦다 — 같은 날 오전이다.
    expect(purgeAt(trialEndsAt, now)?.getTime()).toBe(now.getTime() + day(7))
    expect(purgeAt(trialEndsAt, now)!.getTime() - eligibleAt.getTime()).toBeLessThan(day(1))
    expect(noticeDates(trialEndsAt, now)).toEqual({ purgeDate: '1월 4일', lastKeepDate: '1월 3일' })
  })
  test('ⓑ D-3 늦은 발송 → 파기 = 발송 + 7일', () => {
    const now = new Date(eligibleAt.getTime() - day(3) + 9.5 * 3600_000)
    expect(purgeAt(trialEndsAt, now)?.getTime()).toBe(now.getTime() + day(7))
    expect(noticeDates(trialEndsAt, now)).toEqual({ purgeDate: '1월 8일', lastKeepDate: '1월 7일' })
  })
  test('ⓒ 기한 지난 뒤 첫 발송 → 파기 = 발송 + 7일', () => {
    const now = new Date(eligibleAt.getTime() + day(2) + 9.5 * 3600_000)
    expect(purgeAt(trialEndsAt, now)?.getTime()).toBe(now.getTime() + day(7))
    expect(noticeDates(trialEndsAt, now)).toEqual({
      purgeDate: '1월 13일',
      lastKeepDate: '1월 12일',
    })
  })
})
