import { pickRefreshOrders, type RefreshLine, type VanishCheck } from '../operations'
import { REFRESH_MAX_ORDERS } from '../types'

const DAY = 86_400_000
const HOUR = 3_600_000
const now = new Date('2026-12-23T08:10:00.000Z')
const ago = (ms: number) => new Date(now.getTime() - ms)
const ln = (id: string, paidDaysAgo: number, seenHoursAgo: number): RefreshLine => ({
  externalOrderId: id,
  paidAt: ago(paidDaysAgo * DAY),
  lastSeenAt: ago(seenHoursAgo * HOUR),
})
/** 마지막 성공 OBSERVE: 8일 전 ~ 지금까지 읽었고 6시간 전에 시작. */
const vanish: VanishCheck = { from: ago(8 * DAY), to: now, since: ago(6 * HOUR) }
const ids = (r: { orderId: string }[]) => r.map((o) => o.orderId)

describe('pickRefreshOrders', () => {
  it('결제 3일 미만이라도 마지막 관측 이후 못 본 줄은 포함', () => {
    const r = pickRefreshOrders([ln('V', 1, 8)], now, vanish)
    expect(ids(r)).toEqual(['V'])
  })

  it('마지막 관측이 본 줄(lastSeenAt ≥ since)은 제외', () => {
    expect(pickRefreshOrders([ln('S', 1, 1)], now, vanish)).toEqual([])
  })

  it('방금 재조회가 본 줄(쿨다운 4시간 이내)은 제외 — 같은 날 반복 호출 방지', () => {
    // since 보다 오래됐더라도 4시간 안이면 제외
    const v: VanishCheck = { from: ago(8 * DAY), to: now, since: ago(1 * HOUR) }
    expect(pickRefreshOrders([ln('C', 1, 3)], now, v)).toEqual([])
    expect(ids(pickRefreshOrders([ln('C', 1, 5)], now, v))).toEqual(['C'])
  })

  it('관측 창 밖(결제일이 from 이전 / to 이후)은 사라진 줄로 보지 않는다', () => {
    const narrow: VanishCheck = { from: ago(2 * DAY), to: ago(1 * HOUR), since: ago(6 * HOUR) }
    expect(pickRefreshOrders([ln('OLD', 2.5, 8), ln('NEW', 0.01, 8)], now, narrow)).toEqual([])
  })

  it('성공한 관측이 없으면(vanish=null) 기존 규칙만: 3일 미만 제외, 3~90일 포함, 90일 초과 제외', () => {
    const r = pickRefreshOrders([ln('A', 1, 8), ln('B', 5, 8), ln('C', 91, 8)], now, null)
    expect(ids(r)).toEqual(['B'])
  })

  it('정렬: 사라진 줄 → 30일 이내 → 30~90일, 같은 구간은 lastSeenAt 오래된 순', () => {
    const r = pickRefreshOrders(
      [ln('OLD60', 60, 100), ln('R1', 10, 20), ln('R2', 10, 40), ln('V', 1, 8)],
      now,
      vanish
    )
    expect(ids(r)).toEqual(['V', 'R2', 'R1', 'OLD60'])
  })

  it('같은 주문의 여러 줄은 한 번만, 상한 REFRESH_MAX_ORDERS 유지(사라진 줄이 먼저 남는다)', () => {
    const many = Array.from({ length: REFRESH_MAX_ORDERS + 20 }, (_, i) => ln(`R${i}`, 10, 20 + i))
    const r = pickRefreshOrders([...many, ln('V', 1, 8), ln('V', 1, 9)], now, vanish)
    expect(r).toHaveLength(REFRESH_MAX_ORDERS)
    expect(ids(r)[0]).toBe('V')
    expect(ids(r).filter((o) => o === 'V')).toHaveLength(1)
  })

  it('결과에 결제일(창 계산용)이 담긴다', () => {
    const [o] = pickRefreshOrders([ln('V', 1, 8)], now, vanish)
    expect(o.paidAt.getTime()).toBe(ago(DAY).getTime())
  })
})
