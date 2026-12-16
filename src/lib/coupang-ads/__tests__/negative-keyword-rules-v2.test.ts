import {
  breakevenCpa,
  classifyKeywords,
  matchTerms,
  negativeKeywordWindow,
  normalizeTerm,
  type KeywordAggRow,
  type KeywordStatusRow,
  type TermRow,
} from '../negative-keyword-rules'
import { computeBreakevenSuggestion } from '../campaign-breakeven-suggestion'

const NOW = new Date('2026-11-25T03:00:00Z')
const row = (over: Partial<KeywordAggRow> = {}): KeywordAggRow => ({
  campaignId: 'c1',
  keyword: 'kw',
  adCost30: 10_000,
  clicks30: 10,
  orders30: 0,
  lastSpendDate: '2026-11-20',
  adCost90: 10_000,
  orders90: 0,
  revenue90: 0,
  ...over,
})
const names = new Map([['c1', '캠페인1']])
const term = (t: string): TermRow => ({ campaignId: 'c1', term: t, normalized: normalizeTerm(t) })
const run = (
  rows: KeywordAggRow[],
  o: { statuses?: KeywordStatusRow[]; terms?: TermRow[]; be?: number } = {}
) =>
  classifyKeywords(rows, o.statuses ?? [], names, NOW, {
    terms: o.terms,
    breakevens: o.be ? new Map([['c1', o.be]]) : undefined,
  })[0]

describe('normalizeTerm / matchTerms', () => {
  it('공백 제거·소문자·NFC', () => {
    expect(normalizeTerm(' 눈  닦는 Tissue ')).toBe('눈닦는tissue')
    expect(normalizeTerm('가')).toBe('가') // NFD → NFC
  })
  it('공백 무시 부분 일치, 대소문자 무시, 처음 걸린 단어 반환', () => {
    const terms = [term('눈 닦는'), term('ATOMY')]
    expect(matchTerms('눈닦는 티슈', terms)).toBe('눈 닦는')
    expect(matchTerms('애터미 atomy 티슈', terms)).toBe('ATOMY')
    expect(matchTerms('클렌징티슈', terms)).toBeNull()
    expect(matchTerms('아무거나', [])).toBeNull()
  })
})

describe('breakevenCpa', () => {
  it('객단가 30,000원·손익분기 286% → 10,490원 (퍼센트 단위 반영)', () => {
    expect(breakevenCpa(300_000, 10, 286)).toBe(10_490)
  })
  it('손익분기 없음·주문 0·매출 0 이면 기본 1만 원', () => {
    expect(breakevenCpa(300_000, 10, null)).toBe(10_000)
    expect(breakevenCpa(0, 0, 286)).toBe(10_000)
    expect(breakevenCpa(0, 5, 286)).toBe(10_000)
  })
})

describe('캠페인별 minAdCost', () => {
  it('손익분기 CPA 가 후보 하한이 된다(객단가는 캠페인 30일 매출÷주문)', () => {
    // 객단가 30,000(주문 10·매출 300,000), CPA 10,490
    const sold = row({
      keyword: 'sold',
      adCost30: 50_000,
      orders30: 10,
      revenue30: 300_000,
      orders90: 10,
    })
    const c = run(
      [sold, row({ keyword: 'a', adCost30: 10_489 }), row({ keyword: 'b', adCost30: 10_490 })],
      { be: 286 }
    )
    expect(c.minAdCost).toBe(10_490)
    expect(c.candidates.map((k) => k.keyword)).toEqual(['b'])
  })
  it('손익분기 없으면 1만 원, 있어도 주문 0 이면 1만 원', () => {
    expect(run([row()]).minAdCost).toBe(10_000)
    expect(run([row()], { be: 286 }).minAdCost).toBe(10_000)
    expect(run([row()]).breakevenRoas).toBeNull()
  })
})

describe('사전 매칭', () => {
  const terms = [term('티슈')]
  it('금액·클릭 조건 없이 termCandidates 로, candidates 엔 안 들어감', () => {
    const c = run([row({ keyword: '눈 닦는 티슈', adCost30: 500, clicks30: 1 })], { terms })
    expect(c.termCandidates).toEqual([
      {
        keyword: '눈 닦는 티슈',
        adCost30: 500,
        clicks30: 1,
        orders30: 0,
        lastSpendDate: '2026-11-20',
        matchedTerm: '티슈',
      },
    ])
    expect(c.candidates).toEqual([])
  })
  it('숫자 규칙 후보와 겹치면 candidates 에만', () => {
    const c = run([row({ keyword: '티슈' })], { terms })
    expect(c.candidates).toHaveLength(1)
    expect(c.termCandidates).toEqual([])
  })
  it('90일 주문이 있으면 보호 + matchedTerm', () => {
    const c = run(
      [row({ keyword: '티슈', adCost30: 500, clicks30: 1, orders90: 2, revenue90: 4_000 })],
      { terms }
    )
    expect(c.termCandidates).toEqual([])
    expect(c.protected[0]).toMatchObject({ keyword: '티슈', matchedTerm: '티슈', orders90: 2 })
  })
  it('다른 캠페인 사전은 적용 안 됨, 제외 안 함 기간이면 숨김', () => {
    const other: TermRow = { campaignId: 'c2', term: '티슈', normalized: '티슈' }
    expect(
      run([row({ keyword: '티슈', adCost30: 500 })], { terms: [other] }).termCandidates
    ).toEqual([])
    const st: KeywordStatusRow = {
      campaignId: 'c1',
      keyword: '티슈',
      removedAt: null,
      dismissedUntil: new Date('2026-12-01'),
    }
    expect(
      run([row({ keyword: '티슈', adCost30: 500 })], { terms, statuses: [st] }).termCandidates
    ).toEqual([])
  })
})

describe('관련성 검토', () => {
  const st = (relevantUntil: Date | null): KeywordStatusRow => ({
    campaignId: 'c1',
    keyword: 'kw',
    removedAt: null,
    dismissedUntil: null,
    relevantUntil,
  })
  it('3,000원 경계: 2,999 제외 / 3,000 포함, 광고비 큰 순', () => {
    const c = run([
      row({ keyword: 'a', adCost30: 2_999, clicks30: 1 }),
      row({ keyword: 'b', adCost30: 3_000, clicks30: 1 }),
      row({ keyword: 'c', adCost30: 5_000, clicks30: 1 }),
    ])
    expect(c.review.map((k) => k.keyword)).toEqual(['c', 'b'])
  })
  it('후보·사전 후보·30일 주문 있음·제거는 검토에서 빠짐', () => {
    const c = run(
      [
        row({ keyword: 'cand' }), // 숫자 후보
        row({ keyword: 'dict', adCost30: 4_000, clicks30: 1 }),
        row({ keyword: 'sold', adCost30: 4_000, clicks30: 1, orders30: 1, orders90: 1 }),
        row({ keyword: 'gone', adCost30: 4_000, clicks30: 1 }),
        row({ keyword: 'ok', adCost30: 4_000, clicks30: 1 }),
      ],
      {
        terms: [term('dict')],
        statuses: [
          { campaignId: 'c1', keyword: 'gone', removedAt: new Date(), dismissedUntil: null },
        ],
      }
    )
    expect(c.review.map((k) => k.keyword)).toEqual(['ok'])
  })
  it('relevantUntil 미래면 숨김, 과거면 다시 나옴', () => {
    const r = [row({ adCost30: 4_000, clicks30: 1 })]
    expect(run(r, { statuses: [st(new Date('2026-12-30'))] }).review).toEqual([])
    expect(run(r, { statuses: [st(new Date('2026-11-01'))] }).review).toHaveLength(1)
  })
  it('relevantUntil 은 효율 판정(후보)에 영향 없음', () => {
    expect(run([row()], { statuses: [st(new Date('2026-12-30'))] }).candidates).toHaveLength(1)
  })
})

const ml = (rows: KeywordAggRow[], o: Parameters<typeof run>[1] = {}) =>
  run(rows, o)?.marginLoss ?? []

describe('마진 손실', () => {
  const loss = (over: Partial<KeywordAggRow> = {}) =>
    row({
      adCost30: 0,
      clicks30: 0,
      marginAdCost: 100_000,
      marginClicks: 30,
      marginOrders: 5,
      marginRevenue: 200_000, // ROAS 200%
      ...over,
    })
  it('ROAS < 손익분기×0.8 일 때만: 250% → 기준 200% 이므로 200 은 미달 아님', () => {
    expect(ml([loss()], { be: 250 })).toHaveLength(0) // 200 == 250*0.8, 경계 제외
    expect(ml([loss({ marginRevenue: 199_000 })], { be: 250 })).toHaveLength(1)
  })
  it('클릭 29 제외·30 포함, 주문 0 제외, 손익분기 없으면 항상 빈 배열', () => {
    const base = { marginRevenue: 100_000 }
    expect(ml([loss({ ...base, marginClicks: 29 })], { be: 300 })).toEqual([])
    expect(ml([loss({ ...base, marginClicks: 30 })], { be: 300 })).toHaveLength(1)
    expect(ml([loss({ ...base, marginOrders: 0 })], { be: 300 })).toEqual([])
    expect(ml([loss(base), row()])).toEqual([])
  })
  it('추정 손실 = 매출÷(BE/100) − 광고비, 최근 30일 ROAS·회복 표시, 손실 큰 순', () => {
    const c = run(
      [
        loss({
          keyword: 'a',
          marginRevenue: 100_000,
          marginAdCost: 100_000,
          adCost30: 10_000,
          revenue30: 40_000,
        }),
        loss({ keyword: 'b', marginRevenue: 100_000, marginAdCost: 300_000 }),
      ],
      { be: 250 }
    )
    // a: 100,000/2.5 − 100,000 = −60,000 / b: 40,000 − 300,000 = −260,000
    expect(c.marginLoss.map((m) => [m.keyword, m.estimatedLoss])).toEqual([
      ['b', -260_000],
      ['a', -60_000],
    ])
    expect(c.marginLoss[1]).toMatchObject({ roas: 100, roas30: 400, recovered: true })
    expect(c.marginLoss[0]).toMatchObject({ roas30: null, recovered: false })
  })
  it('최근 30일 지출이 없어도 마진 창 지출이 있으면 판정(보호·후보와 무관)', () => {
    const c = run([loss({ orders90: 5, marginRevenue: 50_000 })], { be: 300 })
    expect(c.marginLoss).toHaveLength(1)
    expect(c.protected).toEqual([])
  })
  it('「제외 안 함」 기간이면 마진 손실에서도 숨김, 지나면 다시 나옴', () => {
    const k = loss({ marginRevenue: 100_000 })
    const st = (d: string): KeywordStatusRow => ({
      campaignId: 'c1',
      keyword: 'kw',
      removedAt: null,
      dismissedUntil: new Date(d),
      relevantUntil: null,
    })
    expect(ml([k], { be: 300, statuses: [st('2026-12-20')] })).toEqual([])
    expect(ml([k], { be: 300, statuses: [st('2026-11-01')] })).toHaveLength(1)
  })
})

describe('주력 검색어 표시', () => {
  it('마진 창 캠페인 광고비 중 20% 이상이면 core, 미만이면 아님', () => {
    const base = { marginClicks: 30, marginOrders: 1, adCost30: 0, clicks30: 0 }
    const c = run(
      [
        row({ ...base, keyword: 'big', marginAdCost: 200_000, marginRevenue: 100_000 }),
        row({ ...base, keyword: 'small', marginAdCost: 100_000, marginRevenue: 50_000 }),
        row({ ...base, keyword: 'other', marginAdCost: 700_000, marginRevenue: 3_000_000 }),
      ],
      { be: 250 }
    )
    const by = Object.fromEntries(c.marginLoss.map((m) => [m.keyword, m]))
    expect(by.big).toMatchObject({ core: true, adShare: 0.2 })
    expect(by.small).toMatchObject({ core: false, adShare: 0.1 })
    expect(by.other).toBeUndefined() // ROAS 428% — 손실 아님(분모에는 포함)
  })
})

describe('window', () => {
  it('마진 창 = 104일 전 ~ 14일 전 [start, end)', () => {
    const w = negativeKeywordWindow(NOW) // end = 2026-11-24T15:00Z
    expect(w.marginStart.toISOString()).toBe('2026-08-12T15:00:00.000Z')
    expect(w.marginEnd.toISOString()).toBe('2026-11-10T15:00:00.000Z')
  })
})

describe('computeBreakevenSuggestion', () => {
  const opt = (over = {}) => ({
    revenue: 1000,
    adCost: 100,
    contributionProfit: 150,
    costMissing: false,
    ...over,
  })
  // 광고비 전 마진율 = (150+100)/1000 = 25% → 손익분기 400
  it('광고비 귀속 가중 평균 → 100/마진율', () => {
    const r = computeBreakevenSuggestion({
      campaignAdTotal: 100,
      byOption: new Map([
        ['a', 50],
        ['b', 50],
      ]),
      options: new Map([
        ['a', opt()],
        ['b', opt({ contributionProfit: 400 })],
      ]), // 25%, 50%
    })
    expect(r).toMatchObject({ breakevenRoas: 266.7, coverage: 1, holdReason: null }) // 평균 37.5%
  })
  it('연결률 50% 미만 보류', () => {
    expect(
      computeBreakevenSuggestion({
        campaignAdTotal: 100,
        byOption: new Map([['a', 49]]),
        options: new Map([['a', opt()]]),
      })
    ).toMatchObject({ breakevenRoas: null, holdReason: 'LOW_COVERAGE' })
  })
  it('원가 누락 옵션 귀속 광고비 10% 초과 보류, 10% 이하는 통과', () => {
    const mk = (miss: number) =>
      computeBreakevenSuggestion({
        campaignAdTotal: 100,
        byOption: new Map([
          ['a', 100 - miss],
          ['b', miss],
        ]),
        options: new Map([
          ['a', opt()],
          ['b', opt({ costMissing: true })],
        ]),
      })
    expect(mk(11).holdReason).toBe('COST_MISSING')
    expect(mk(10).holdReason).toBeNull()
  })
  it('마진율 ≤ 0 보류, 판매 데이터 없음 보류, 범위 밖 보류', () => {
    const one = (o: object) =>
      computeBreakevenSuggestion({
        campaignAdTotal: 10,
        byOption: new Map([['a', 10]]),
        options: new Map([['a', opt(o)]]),
      })
    expect(one({ contributionProfit: -100 }).holdReason).toBe('NON_POSITIVE_MARGIN')
    expect(one({ revenue: 0 }).holdReason).toBe('NO_MARGIN_DATA')
    expect(one({ contributionProfit: -90 }).holdReason).toBe('OUT_OF_RANGE') // 마진율 1% → 10,000%
  })
})
