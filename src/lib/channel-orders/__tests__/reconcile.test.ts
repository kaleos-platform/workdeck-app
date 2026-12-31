import {
  diagnose,
  evaluateGate,
  judge,
  statusCategory,
  type ExcelOrder,
  type MatchRule,
  type GateInput,
  type ObsLine,
  type ScanLine,
} from '../reconcile'
import { buildTodoReport } from '../reconcile-run'

const NOW = new Date('2026-11-23T03:00:00.000Z') // 월요일 12:00 KST
const hAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000)
// 판정 창 W = [KST 자정 기준 7일 전 00:00, 전수 조회 시작 시각)
const WIN = { from: new Date('2026-11-15T15:00:00.000Z'), to: NOW }

const obs = (o: Partial<ObsLine> & { key: string; orderId: string }): ObsLine => ({
  quantity: 1,
  status: 'PAYED',
  claimStatus: null,
  paidAt: hAgo(1),
  shippingDueAt: null,
  trackingNumber: null,
  dispatchedAt: null,
  deliveryKind: 'NORMAL',
  productName: '상품',
  target: 'L:1',
  lastSeenAt: NOW,
  ...o,
})
const scan = (
  key: string,
  orderId: string,
  quantity = 1,
  status = 'PAYED',
  paidAt = hAgo(1)
): ScanLine => ({
  key,
  orderId,
  quantity,
  status,
  paidAt,
})
const excel = (orderNumber: string, quantity = 1, extra: Partial<ExcelOrder> = {}): ExcelOrder => ({
  orderNumber,
  quantity,
  completed: false,
  targets: ['L:1'],
  channelLinked: true,
  orderDate: hAgo(1),
  ...extra,
})
const RULE = { field: 'externalOrderId' as const }

describe('judge', () => {
  it('전수에는 있으나 관측에 없는 행(주문의 일부 행 누락) = A', () => {
    const v = judge({
      now: NOW,
      window: WIN,
      obs: [obs({ key: 'L1', orderId: 'O1' })],
      scan: [scan('L1', 'O1'), scan('L2', 'O1')],
      excel: [],
      rule: RULE,
    })
    expect(v.A).toHaveLength(1)
  })

  it('행 수량 차이 = A', () => {
    const v = judge({
      now: NOW,
      window: WIN,
      obs: [obs({ key: 'L1', orderId: 'O1', quantity: 1 })],
      scan: [scan('L1', 'O1', 2)],
      excel: [],
      rule: RULE,
    })
    expect(v.A).toHaveLength(1)
  })

  it('엑셀에는 있는데 관측에 주문 자체가 없음 = A', () => {
    const v = judge({ now: NOW, window: WIN, obs: [], scan: [], excel: [excel('O9')], rule: RULE })
    expect(v.A).toHaveLength(1)
  })

  it('마지막 채널 수집 뒤에 등록한 주문은 관측에 없어도 A 보류', () => {
    const run = (createdAt: Date) =>
      judge({
        now: NOW,
        window: WIN,
        obs: [],
        scan: [],
        excel: [excel('O9', 1, { createdAt })],
        rule: RULE,
        lastObservedAt: hAgo(1),
      })
    expect(run(hAgo(0.5)).A).toHaveLength(0)
    expect(run(hAgo(2)).A).toHaveLength(1)
  })

  it('관측 수량 < 엑셀 수량 = A, 관측 > 엑셀 = C', () => {
    const lo = judge({
      now: NOW,
      window: WIN,
      obs: [obs({ key: 'L1', orderId: 'O1' })],
      scan: [],
      excel: [excel('O1', 2)],
      rule: RULE,
    })
    expect(lo.A).toHaveLength(1)
    const hi = judge({
      now: NOW,
      window: WIN,
      obs: [obs({ key: 'L1', orderId: 'O1', quantity: 3 })],
      scan: [],
      excel: [excel('O1', 2)],
      rule: RULE,
    })
    expect(hi.C).toHaveLength(1)
    expect(hi.A).toHaveLength(0)
  })

  it('한 주문이 여러 DelOrder 로 분할 등록되면 수량 합계로 비교(일치 시 이상 없음)', () => {
    const v = judge({
      now: NOW,
      window: WIN,
      obs: [obs({ key: 'L1', orderId: 'O1', quantity: 3 })],
      scan: [scan('L1', 'O1', 3)],
      excel: [excel('O1', 1), excel('o-1', 2)],
      rule: RULE,
    })
    expect(v).toEqual({ A: [], B: [], C: [], D: [], E: [], F: [], X: [], R: [] })
  })

  it('일대다: 관측 행 여러 개 합계 = 엑셀 한 건', () => {
    const v = judge({
      now: NOW,
      window: WIN,
      obs: [
        obs({ key: 'L1', orderId: 'O1', quantity: 1 }),
        obs({ key: 'L2', orderId: 'O1', quantity: 2 }),
      ],
      scan: [],
      excel: [excel('O1', 3)],
      rule: RULE,
    })
    expect(v.A.length + v.C.length).toBe(0)
  })

  it('상품 대응 불가(target null) = C', () => {
    const v = judge({
      now: NOW,
      window: WIN,
      obs: [obs({ key: 'L1', orderId: 'O1', target: null })],
      scan: [],
      excel: [excel('O1')],
      rule: RULE,
    })
    expect(v.C).toHaveLength(1)
  })

  it('B: 결제 후 영업일 1일 지났는데 엑셀 없음 / 지나기 전엔 아님', () => {
    const old = judge({
      now: NOW,
      window: WIN,
      obs: [obs({ key: 'L1', orderId: 'O1', paidAt: hAgo(72) })],
      scan: [],
      excel: [],
      rule: RULE,
    })
    expect(old.B).toHaveLength(1)
    const fresh = judge({
      now: NOW,
      window: WIN,
      obs: [obs({ key: 'L1', orderId: 'O1', paidAt: hAgo(2) })],
      scan: [],
      excel: [],
      rule: RULE,
    })
    expect(fresh.B).toHaveLength(0)
  })

  it('D: 채널 취소인데 엑셀 미완료 묶음', () => {
    const v = judge({
      now: NOW,
      window: WIN,
      obs: [obs({ key: 'L1', orderId: 'O1', status: 'CANCELED', claimStatus: 'CANCEL' })],
      scan: [],
      excel: [excel('O1', 1, { completed: false })],
      rule: RULE,
    })
    expect(v.D).toHaveLength(1)
  })

  it('E: 송장 없고 출고기한 지남', () => {
    const v = judge({
      now: NOW,
      window: WIN,
      obs: [obs({ key: 'L1', orderId: 'O1', shippingDueAt: hAgo(5) })],
      scan: [],
      excel: [excel('O1')],
      rule: RULE,
    })
    expect(v.E).toHaveLength(1)
  })

  it('도착보장(ARRIVAL_GUARANTEE)은 B 에서 제외', () => {
    const v = judge({
      now: NOW,
      window: WIN,
      obs: [obs({ key: 'L1', orderId: 'O1', paidAt: hAgo(72), deliveryKind: 'ARRIVAL_GUARANTEE' })],
      scan: [],
      excel: [],
      rule: RULE,
    })
    expect(v.B).toHaveLength(0)
  })

  it('매칭 키 규칙이 없으면 엑셀 대조는 C(일치로 치지 않음)', () => {
    const v = judge({
      now: NOW,
      window: WIN,
      obs: [obs({ key: 'L1', orderId: 'O1' })],
      scan: [],
      excel: [excel('O1')],
      rule: null,
    })
    expect(v.C).toHaveLength(1)
  })
})

describe('판정 창 W 와 상태 시차', () => {
  const j = (o: Partial<Parameters<typeof judge>[0]>) =>
    judge({ now: NOW, window: WIN, obs: [], scan: [], excel: [], rule: RULE, ...o })
  const outside = new Date(WIN.from.getTime() - 3_600_000) // W 시작 1시간 전(= 8일 전)

  it('W 밖 결제 scan 행은 관측에 없어도 A 가 아니다', () => {
    const v = j({ scan: [scan('L9', 'O9', 1, 'PAYED', outside)] })
    expect(v.A).toHaveLength(0)
  })
  it('W 안 경계(자정 정각) scan 행은 판정 대상', () => {
    const v = j({ scan: [scan('L9', 'O9', 1, 'PAYED', WIN.from)] })
    expect(v.A).toHaveLength(1)
  })
  it('W 밖 결제 + 종결된 관측 행은 B 후보에서도 빠진다', () => {
    const v = j({
      obs: [obs({ key: 'L1', orderId: 'O1', paidAt: outside, dispatchedAt: hAgo(100) })],
    })
    expect(v.B).toHaveLength(0)
  })
  it('W 밖 결제여도 미종결 관측 행은 판정에 남는다(B)', () => {
    const v = j({ obs: [obs({ key: 'L1', orderId: 'O1', paidAt: outside })] })
    expect(v.B).toHaveLength(1)
  })
  const old = new Date(NOW.getTime() - 20 * 86_400_000)
  it('오래된 미종결 관측 행 + W 밖 등록 = B 아님(오탐 방지)', () => {
    const v = j({
      obs: [obs({ key: 'L1', orderId: 'O1', paidAt: old, status: 'N21', trackingNumber: 'T1' })],
      excel: [excel('O1', 1, { orderDate: old })],
    })
    expect(v.B).toHaveLength(0)
    expect(v.A).toHaveLength(0)
    expect(v.D).toHaveLength(0)
  })
  it('오래된 미종결 관측 행 + 등록 없음 = 여전히 B', () => {
    const v = j({
      obs: [obs({ key: 'L1', orderId: 'O1', paidAt: old, status: 'N21', trackingNumber: 'T1' })],
    })
    expect(v.B).toHaveLength(1)
  })
  it('관측 행 없는 W 밖 등록은 A·D 를 만들지 않는다', () => {
    const v = j({ excel: [excel('O1', 1, { orderDate: old })] })
    expect(v.A).toHaveLength(0)
    expect(v.D).toHaveLength(0)
  })
  it('W 의 KST 날짜 범위 밖(8~9일 전) 엑셀 행은 A 를 만들지 않는다', () => {
    const v = j({
      excel: [
        excel('O8', 1, { orderDate: new Date(NOW.getTime() - 8 * 86_400_000) }),
        excel('O9', 1, { orderDate: new Date(NOW.getTime() - 9 * 86_400_000) }),
      ],
    })
    expect(v.A).toHaveLength(0)
  })
  it('결제가 W 직전이고 이미 출고된 주문이 W 안에 등록돼 있으면 A 가 아니다', () => {
    const v = j({
      obs: [obs({ key: 'L1', orderId: 'O1', paidAt: outside, dispatchedAt: hAgo(100) })],
      excel: [excel('O1', 1, { orderDate: WIN.from })],
    })
    expect(v.A).toHaveLength(0)
    expect(v.C).toHaveLength(0)
    expect(v.B).toHaveLength(0)
  })
  it('W 날짜 범위 안(7일 전) 엑셀 행은 대조한다', () => {
    const v = j({
      excel: [excel('O7', 1, { orderDate: new Date(NOW.getTime() - 7 * 86_400_000) })],
    })
    expect(v.A).toHaveLength(1)
  })

  it('statusCategory: 취소 / 출고됨 / 그 외', () => {
    expect(statusCategory('CANCELED', null)).toBe('CANCELLED')
    expect(statusCategory('C10', null)).toBe('CANCELLED')
    expect(statusCategory('N10', 'CANCEL')).toBe('CANCELLED')
    expect(statusCategory('N30', null)).toBe('SHIPPED')
    expect(statusCategory('DELIVERING', null)).toBe('SHIPPED')
    expect(statusCategory('N10', null)).toBe('OTHER')
    expect(statusCategory('PAYED', null)).toBe('OTHER')
  })
  it('같은 범주의 원문 상태 차이는 이상이 아니다', () => {
    const v = j({
      obs: [obs({ key: 'L1', orderId: 'O1', status: 'N10' })],
      scan: [scan('L1', 'O1', 1, 'N20')],
    })
    expect(v.A).toHaveLength(0)
    expect(v.F).toHaveLength(0)
  })
  it('범주만 다르고 관측이 scan 시작 이전이면 A 가 아니라 F(상태 시차)', () => {
    const v = j({
      obs: [obs({ key: 'L1', orderId: 'O1', status: 'N10', lastSeenAt: hAgo(0.5) })],
      scan: [scan('L1', 'O1', 1, 'N30')],
    })
    expect(v.A).toHaveLength(0)
    expect(v.F).toHaveLength(1)
  })
  it('범주가 다른데 관측이 scan 시작 이후에 봤다면 A', () => {
    const v = j({
      obs: [
        obs({ key: 'L1', orderId: 'O1', status: 'N10', lastSeenAt: new Date(NOW.getTime() + 1) }),
      ],
      scan: [scan('L1', 'O1', 1, 'N30')],
    })
    expect(v.A).toHaveLength(1)
    expect(v.F).toHaveLength(0)
  })
  it('수량 차이는 시차와 무관하게 A', () => {
    const v = j({
      obs: [obs({ key: 'L1', orderId: 'O1', quantity: 1, lastSeenAt: hAgo(5) })],
      scan: [scan('L1', 'O1', 2)],
    })
    expect(v.A).toHaveLength(1)
  })
})

describe('수집 상태 게이트 — 0건이어도 성공 아님', () => {
  type Scan = NonNullable<GateInput['lastScan']>
  const okScan = (over: Record<string, unknown> = {}): Scan => ({
    status: 'SUCCEEDED',
    finishedAt: hAgo(1),
    counts: {
      periodFrom: hAgo(24 * 7 + 1).toISOString(),
      periodTo: hAgo(1).toISOString(),
      structureOk: true,
      pagesRequested: 3,
      pagesReceived: 3,
      ...over,
    },
  })
  const base: GateInput = {
    now: NOW,
    recentObserve: [{ status: 'SUCCEEDED' }],
    cursor: { at: hAgo(0.5).toISOString(), catchingUp: false },
    lastScan: okScan(),
  }
  it('모두 정상이면 통과', () => expect(evaluateGate(base)).toEqual([]))
  it('최근 24시간 FAILED/PARTIAL', () => {
    expect(evaluateGate({ ...base, recentObserve: [{ status: 'FAILED' }] })).toContain(
      'observe_failed_recent'
    )
    expect(evaluateGate({ ...base, recentObserve: [{ status: 'PARTIAL' }] })).toContain(
      'observe_failed_recent'
    )
  })
  it('커서가 2시간 넘게 뒤처짐', () => {
    expect(
      evaluateGate({ ...base, cursor: { at: hAgo(3).toISOString(), catchingUp: false } })
    ).toContain('cursor_lag')
  })
  it('따라잡는 중·커서 없음', () => {
    expect(
      evaluateGate({ ...base, cursor: { at: hAgo(0.5).toISOString(), catchingUp: true } })
    ).toContain('catching_up')
    expect(evaluateGate({ ...base, cursor: null })).toContain('catching_up')
  })
  it('전수 조회 없음·실패·부분·구조 이상·기간 미달', () => {
    expect(evaluateGate({ ...base, lastScan: null })).toContain('scan_missing')
    expect(evaluateGate({ ...base, lastScan: { ...okScan(), status: 'FAILED' } })).toContain(
      'scan_incomplete'
    )
    expect(evaluateGate({ ...base, lastScan: { ...okScan(), status: 'PARTIAL' } })).toContain(
      'scan_incomplete'
    )
    expect(evaluateGate({ ...base, lastScan: okScan({ structureOk: false }) })).toContain(
      'scan_incomplete'
    )
    expect(evaluateGate({ ...base, lastScan: okScan({ pagesReceived: 2 }) })).toContain(
      'scan_incomplete'
    )
    expect(
      evaluateGate({ ...base, lastScan: okScan({ periodFrom: hAgo(48).toISOString() }) })
    ).toContain('scan_period_short')
  })
  it('전수 조회가 하루 넘게 오래됨', () => {
    expect(evaluateGate({ ...base, lastScan: { ...okScan(), finishedAt: hAgo(30) } })).toContain(
      'scan_missing'
    )
  })
})

describe('diagnose 모드 출력', () => {
  it('주문번호 원문·상품명이 리포트 문자열에 없다', () => {
    const report = diagnose({
      obs: [obs({ key: '2026112312345-1', orderId: '2026112312345', productName: '비밀상품' })],
      excel: [
        { orderNumber: '2026112312345', channelLinked: true },
        { orderNumber: 'AB-9988', channelLinked: false },
      ],
    })
    const r = buildTodoReport({
      outcomes: [{ channel: '스토어(naver)', channelId: 'ch1', mode: 'diagnose', report }],
      now: NOW,
      slot: 'am',
      spaceId: 's1',
    })
    const text = JSON.stringify(r?.blocks)
    expect(text).not.toContain('2026112312345')
    expect(text).not.toContain('AB-9988')
    expect(text).not.toContain('비밀상품')
    expect(text).toContain('N13')
    expect(report.matchRates.find((m) => m.field === 'externalOrderId')).toMatchObject({
      matched: 1,
      total: 1,
    })
  })
})

describe('교환·반품 클레임 X·R', () => {
  // 결제 20일 전(W 밖) 출고 완료 + 교환 재배송 중
  const old = hAgo(24 * 20)
  const ex = (o: Partial<ObsLine> & { key: string }) =>
    obs({
      orderId: 'O1',
      paidAt: old,
      claimStatus: 'EXCHANGE_REDELIVERING',
      dispatchedAt: old,
      trackingNumber: 'T1',
      ...o,
    })
  const run = (
    lines: ObsLine[],
    exchanges: Array<{ ref: string; qty: number }> = [],
    rule: MatchRule = RULE
  ) => judge({ now: NOW, window: WIN, obs: lines, scan: [], excel: [], rule, exchanges })

  it('W 밖 결제 교환 줄도 짝이 없으면 X (미리 채우기 값 포함)', () => {
    const v = run([ex({ key: 'P1', quantity: 2, productName: '텀블러' })])
    expect(v.X).toHaveLength(1)
    expect(v.X[0]).toMatchObject({
      ref: 'O1',
      key: 'O1',
      lineKey: 'P1',
      quantity: 2,
      code: 'exchange',
      productName: '텀블러',
    })
  })

  it('줄 키로 짝이 있으면 X 없음', () => {
    expect(run([ex({ key: 'P1' })], [{ ref: 'P1', qty: 1 }]).X).toHaveLength(0)
  })

  it('거짓 A 해소: 교환 행이 원 상품주문번호로 짝지어지면 X 도 A 도 없다', () => {
    const v = run([ex({ key: 'P1' })], [{ ref: 'P1', qty: 1 }])
    expect(v.A).toHaveLength(0)
    expect(v.X).toHaveLength(0)
  })

  it('주문번호 입력은 교환 줄이 하나뿐일 때만 짝', () => {
    expect(run([ex({ key: 'P1' })], [{ ref: 'O1', qty: 1 }]).X).toHaveLength(0)
    const two = run([ex({ key: 'P1' }), ex({ key: 'P2' })], [{ ref: 'O1', qty: 1 }])
    expect(two.X).toHaveLength(1) // 주문 키 단위 1건
    expect(two.X[0].lineKey).toBe('P1')
  })

  it('줄 단위: 한 줄만 짝이면 다른 줄이 X 에 남는다', () => {
    const v = run([ex({ key: 'P1' }), ex({ key: 'P2' })], [{ ref: 'P1', qty: 1 }])
    expect(v.X).toHaveLength(1)
    expect(v.X[0].lineKey).toBe('P2')
  })

  it('수량 부족이면 X 유지 + 등록/교환 수량', () => {
    const v = run([ex({ key: 'P1', quantity: 3 })], [{ ref: 'P1', qty: 1 }])
    expect(v.X).toHaveLength(1)
    expect(v.X[0]).toMatchObject({ registered: 1, channelQty: 3, quantity: 2 })
  })

  it('REJECT 교환·취소는 제외', () => {
    expect(run([ex({ key: 'P1', claimStatus: 'EXCHANGE_REJECT' })]).X).toHaveLength(0)
    expect(run([ex({ key: 'P1', claimStatus: 'CANCEL_DONE' })]).X).toHaveLength(0)
  })

  it('반품 클레임은 R(code return)', () => {
    const v = run([ex({ key: 'P1', claimStatus: 'RETURN_REQUEST' })])
    expect(v.R).toHaveLength(1)
    expect(v.R[0].code).toBe('return')
    expect(v.X).toHaveLength(0)
  })

  it('N배송 교환은 X 가 아니라 R(exchange_3pl)', () => {
    const v = run([ex({ key: 'P1', deliveryKind: 'ARRIVAL_GUARANTEE' })])
    expect(v.X).toHaveLength(0)
    expect(v.R[0].code).toBe('exchange_3pl')
  })

  it('N배송 반품은 R(return_3pl)', () => {
    const v = run([
      ex({ key: 'P1', claimStatus: 'RETURN_DONE', deliveryKind: 'ARRIVAL_GUARANTEE' }),
    ])
    expect(v.R[0].code).toBe('return_3pl')
  })

  it('규칙 null(rule 없음)이어도 X', () => {
    const v = run([ex({ key: 'P1' })], [], null)
    expect(v.X).toHaveLength(1)
    expect(v.X[0].key).toBe('O1')
  })

  it('교환 줄 송장 없음 + 기한 지남이면 E 에도 잡히지만 X 로도 나온다(묶음 순서가 E 를 가림)', () => {
    const v = run([
      ex({ key: 'P1', trackingNumber: null, dispatchedAt: null, shippingDueAt: hAgo(30) }),
    ])
    expect(v.X).toHaveLength(1)
    expect(v.E).toHaveLength(1)
  })
})
