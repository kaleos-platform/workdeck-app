import {
  kstMonthStart,
  paidCustomerDelta,
  paidSpaceIdsAt,
  type PaidChargeRow,
  type SubscriptionRow,
} from '../paid-customers'

const d = (iso: string) => new Date(iso)
const charge = (spaceId: string, start: string, end: string): PaidChargeRow => ({
  spaceId,
  periodStart: d(start),
  periodEnd: d(end),
})
const sub = (spaceId: string, patch: Partial<SubscriptionRow> = {}): SubscriptionRow => ({
  spaceId,
  status: 'ACTIVE',
  exemptFlag: false,
  currentPeriodEnd: null,
  hasActiveItem: true,
  ...patch,
})

// 2026-12-07 12:00 KST
const NOW = d('2026-12-07T03:00:00Z')
// 지난달 말 = 2026-11-30 23:59:59.999 KST
const LAST_MONTH_END = d('2026-11-30T14:59:59.999Z')

describe('kstMonthStart', () => {
  it('KST 1일 00:00 을 UTC 로 돌려준다', () => {
    expect(kstMonthStart(NOW).toISOString()).toBe('2026-11-30T15:00:00.000Z')
  })
  it('UTC 로는 전날이어도 KST 로 새 달이면 새 달 기준', () => {
    // 2026-11-30T15:00Z = 2026-12-01 00:00 KST
    expect(kstMonthStart(d('2026-11-30T15:00:00Z')).toISOString()).toBe('2026-11-30T15:00:00.000Z')
    // 1ms 전은 11월
    expect(kstMonthStart(d('2026-11-30T14:59:59.999Z')).toISOString()).toBe(
      '2026-10-31T15:00:00.000Z'
    )
  })
  it('연말 경계', () => {
    expect(kstMonthStart(d('2026-12-31T15:00:00Z')).toISOString()).toBe('2026-12-31T15:00:00.000Z')
  })
})

describe('paidSpaceIdsAt — 기간 경계', () => {
  const T = d('2026-12-01T00:00:00Z')
  it('periodStart = T 는 덮는다', () => {
    const ids = paidSpaceIdsAt(
      T,
      [charge('a', '2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z')],
      [],
      {
        excludeExempt: false,
      }
    )
    expect([...ids]).toEqual(['a'])
  })
  it('periodEnd = T 는 덮지 않는다', () => {
    const ids = paidSpaceIdsAt(
      T,
      [charge('a', '2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z')],
      [],
      {
        excludeExempt: false,
      }
    )
    expect(ids.size).toBe(0)
  })
  it('지난달 말(1일 00:00 KST - 1ms)에 끝나는 청구는 지난달 말을 덮는다', () => {
    const c = charge('a', '2026-10-31T15:00:00Z', '2026-11-30T15:00:00Z')
    expect(paidSpaceIdsAt(LAST_MONTH_END, [c], [], { excludeExempt: false }).has('a')).toBe(true)
    expect(paidSpaceIdsAt(d('2026-11-30T15:00:00Z'), [c], [], { excludeExempt: false }).size).toBe(
      0
    )
  })
})

describe('paidSpaceIdsAt — 갱신 결과 대기 유예', () => {
  const cpe = '2026-12-05T00:00:00Z'
  const prev = charge('a', '2026-11-05T00:00:00Z', cpe)
  it('PAST_DUE + 직전 주기 결제 + 7일 안 → 유료', () => {
    const ids = paidSpaceIdsAt(
      NOW,
      [prev],
      [sub('a', { status: 'PAST_DUE', currentPeriodEnd: d(cpe) })],
      {
        excludeExempt: true,
      }
    )
    expect(ids.has('a')).toBe(true)
  })
  it('7일 이상 지나면 유료 아님', () => {
    const ids = paidSpaceIdsAt(
      d('2026-12-12T00:00:00Z'),
      [prev],
      [sub('a', { status: 'PAST_DUE', currentPeriodEnd: d(cpe) })],
      { excludeExempt: true }
    )
    expect(ids.size).toBe(0)
  })
  it('직전 주기 결제가 없으면 유예 없음', () => {
    const ids = paidSpaceIdsAt(
      NOW,
      [],
      [sub('a', { status: 'ACTIVE', currentPeriodEnd: d(cpe) })],
      {
        excludeExempt: true,
      }
    )
    expect(ids.size).toBe(0)
  })
  it('마지막 deck 해지 예약(ACTIVE item 없음)은 기간 끝나면 cron 전이라도 유료 아님', () => {
    const s = sub('a', { status: 'ACTIVE', currentPeriodEnd: d(cpe), hasActiveItem: false })
    expect(
      paidSpaceIdsAt(d('2026-12-04T23:59:59Z'), [prev], [s], { excludeExempt: true }).has('a')
    ).toBe(true)
    expect(paidSpaceIdsAt(d(cpe), [prev], [s], { excludeExempt: true }).size).toBe(0)
  })
  it('EXPIRED 는 유예 없음', () => {
    const ids = paidSpaceIdsAt(
      NOW,
      [prev],
      [sub('a', { status: 'EXPIRED', currentPeriodEnd: d(cpe) })],
      {
        excludeExempt: true,
      }
    )
    expect(ids.size).toBe(0)
  })
})

describe('paidSpaceIdsAt — 면제', () => {
  const c = charge('a', '2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z')
  it('지금 기준은 면제 구독 Space 를 뺀다(구독 EXPIRED 여도)', () => {
    const s = sub('a', { status: 'EXPIRED', exemptFlag: true })
    expect(paidSpaceIdsAt(NOW, [c], [s], { excludeExempt: true }).size).toBe(0)
    expect(paidSpaceIdsAt(NOW, [c], [s], { excludeExempt: false }).has('a')).toBe(true)
  })
})

describe('paidCustomerDelta', () => {
  it('신규·해지 동시 → delta = 신규 - 해지', () => {
    const charges = [
      // keep: 지난달 말·지금 모두
      charge('keep', '2026-11-20T00:00:00Z', '2026-12-20T00:00:00Z'),
      // churn: 11/25 에 끝, 갱신 없음
      charge('churn', '2026-10-25T00:00:00Z', '2026-11-25T00:00:00Z'),
      charge('churn', '2026-11-25T00:00:00Z', '2026-12-03T00:00:00Z'),
      // new1, new2: 이번 달 첫 결제
      charge('new1', '2026-12-02T00:00:00Z', '2027-01-02T00:00:00Z'),
      charge('new2', '2026-12-06T00:00:00Z', '2027-01-06T00:00:00Z'),
    ]
    const subs = [sub('churn', { status: 'CANCELED', currentPeriodEnd: d('2026-12-03T00:00:00Z') })]
    const r = paidCustomerDelta(NOW, charges, subs)
    expect(r.currentSpaceIds.sort()).toEqual(['keep', 'new1', 'new2'])
    expect(r.previousCount).toBe(2)
    expect(r.newCount).toBe(2)
    expect(r.churnedCount).toBe(1)
    expect(r.delta).toBe(1)
  })

  it('월말 유예 중 → 이후 EXPIRED 면 두 시점 모두 아님(해지는 지난달 귀속)', () => {
    const charges = [charge('a', '2026-10-28T00:00:00Z', '2026-11-28T00:00:00Z')]
    const pending = [sub('a', { status: 'PAST_DUE', currentPeriodEnd: d('2026-11-28T00:00:00Z') })]
    // 결과 미정(12/02): 두 시점 모두 유료 → 증감 0
    const r1 = paidCustomerDelta(d('2026-12-02T00:00:00Z'), charges, pending)
    expect([r1.previousCount, r1.currentSpaceIds.length, r1.delta]).toEqual([1, 1, 0])
    // 최종 실패(EXPIRED): 두 시점 모두 아님 → 증감 0
    const expired = [sub('a', { status: 'EXPIRED', currentPeriodEnd: d('2026-11-28T00:00:00Z') })]
    const r2 = paidCustomerDelta(NOW, charges, expired)
    expect([r2.previousCount, r2.currentSpaceIds.length, r2.delta]).toEqual([0, 0, 0])
  })

  it('재시도 성공(소급 청구)이면 두 시점 모두 유료', () => {
    const charges = [
      charge('a', '2026-10-28T00:00:00Z', '2026-11-28T00:00:00Z'),
      charge('a', '2026-11-28T00:00:00Z', '2026-12-28T00:00:00Z'),
    ]
    const subs = [sub('a', { currentPeriodEnd: d('2026-12-28T00:00:00Z') })]
    const r = paidCustomerDelta(NOW, charges, subs)
    expect([r.previousCount, r.currentSpaceIds.length, r.delta]).toEqual([1, 1, 0])
  })

  it('일할 청구가 겹쳐도 Space 1곳으로 센다', () => {
    const charges = [
      charge('a', '2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z'),
      charge('a', '2026-12-05T00:00:00Z', '2027-01-01T00:00:00Z'),
    ]
    expect(paidCustomerDelta(NOW, charges, []).currentSpaceIds).toEqual(['a'])
  })
})
