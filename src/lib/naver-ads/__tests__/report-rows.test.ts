/** @jest-environment node */
import {
  adjustCostForVat,
  aggregateConvRows,
  aggregatePerfRows,
  ReportFormatError,
} from '../report-rows'

const perf = (over: Record<number, string> = {}) => {
  const r = [
    '20261115',
    '4409937',
    'cmp-1',
    'grp-1',
    '여성팬티추천',
    'nad-1',
    'bsn-1',
    '23',
    '01',
    '612594',
    'M',
    '1',
    '0',
    '0',
    '1',
    '0',
  ]
  for (const [i, v] of Object.entries(over)) r[Number(i)] = v
  return r
}

describe('aggregatePerfRows', () => {
  it('시간·지역·매체만 다른 행을 하나로 합친다', () => {
    const out = aggregatePerfRows([
      perf(),
      perf({ 7: '09', 8: '02', 9: '8753', 11: '3', 12: '1', 13: '1100', 14: '5' }),
    ])
    expect(out).toEqual([
      {
        date: '2026-11-15',
        customerId: '4409937',
        campaignId: 'cmp-1',
        adgroupId: 'grp-1',
        adId: 'nad-1',
        searchTerm: '여성팬티추천',
        device: 'M',
        impressions: 4,
        clicks: 1,
        cost: 1100,
        rankSum: 6,
      },
    ])
  })
  it('기기·검색어·소재가 다르면 따로 둔다(검색어는 다듬지 않는다)', () => {
    expect(
      aggregatePerfRows([
        perf(),
        perf({ 10: 'P' }),
        perf({ 4: '여성팬티추천 ' }),
        perf({ 4: '' }),
        perf({ 5: 'nad-2' }),
      ])
    ).toHaveLength(5)
  })
  it('2026-03-30 이전 비용은 합친 뒤 ×1.1, 당일부터는 그대로', () => {
    expect(
      aggregatePerfRows([
        perf({ 0: '20260329', 13: '505' }),
        perf({ 0: '20260329', 7: '01', 13: '505' }),
      ])[0].cost
    ).toBe(1111) // round(1010*1.1). 행마다 반올림하면 1112
    expect(aggregatePerfRows([perf({ 0: '20260330', 13: '1000' })])[0].cost).toBe(1000)
    expect(adjustCostForVat(1000, '2026-03-29')).toBe(1100)
  })
  it('열 수가 다르면 ReportFormatError', () => {
    expect(() => aggregatePerfRows([perf().slice(0, 15)])).toThrow(ReportFormatError)
  })
  it('숫자 칸이 숫자가 아니면 ReportFormatError', () => {
    expect(() => aggregatePerfRows([perf({ 13: 'abc' })])).toThrow(ReportFormatError)
  })
  it('빈 입력은 빈 배열', () => expect(aggregatePerfRows([])).toEqual([]))
})

describe('aggregateConvRows', () => {
  const detail = [
    '20261121',
    '4409937',
    'cmp-1',
    'grp-1',
    '질염팬티',
    'nad-1',
    'bsn-1',
    '20',
    '02',
    '684926',
    'M',
    '1',
    'purchase',
    '1',
    '51100',
  ]
  const ad = [
    '20261105',
    '4409937',
    'cmp-1',
    'grp-1',
    '-',
    'nad-1',
    'bsn-1',
    '8753',
    'M',
    '1',
    'purchase',
    '1',
    '54900',
  ]
  it('검색어 전환: 시간·지역·매체를 합치고 직접/간접·전환 종류는 나눈다', () => {
    const out = aggregateConvRows(
      [
        detail,
        [...detail.slice(0, 7), '21', '01', '8753', ...detail.slice(10)],
        [...detail.slice(0, 11), '2', 'purchase', '1', '30000'],
        [...detail.slice(0, 11), '1', 'add_to_cart', '2', '0'],
      ],
      'SHOPPINGKEYWORD_CONVERSION_DETAIL'
    )
    expect(out).toHaveLength(3)
    expect(out.find((r) => r.convMethod === 1 && r.convType === 'purchase')).toMatchObject({
      date: '2026-11-21',
      searchTerm: '질염팬티',
      device: 'M',
      convCount: 2,
      convAmount: 102200,
    })
  })
  it('소재 전환: 검색어는 빈 문자열', () => {
    expect(aggregateConvRows([ad], 'AD_CONVERSION')).toEqual([
      {
        date: '2026-11-05',
        customerId: '4409937',
        campaignId: 'cmp-1',
        adgroupId: 'grp-1',
        adId: 'nad-1',
        searchTerm: '',
        device: 'M',
        convMethod: 1,
        convType: 'purchase',
        convCount: 1,
        convAmount: 54900,
      },
    ])
  })
  it('보고서 종류와 열 수가 안 맞으면 ReportFormatError', () => {
    expect(() => aggregateConvRows([ad], 'SHOPPINGKEYWORD_CONVERSION_DETAIL')).toThrow(
      ReportFormatError
    )
  })
})

describe('형식 오류', () => {
  it('빈 숫자 칸과 8자리가 아닌 날짜를 거부한다', () => {
    expect(() => aggregatePerfRows([perf({ 13: '' })])).toThrow(ReportFormatError)
    expect(() => aggregatePerfRows([perf({ 0: '2026-11-15' })])).toThrow(ReportFormatError)
  })
  it('행 번호는 넣고 행 내용은 넣지 않는다', () => {
    expect(() => aggregatePerfRows([perf(), perf({ 13: 'secret' })])).toThrow(/2행/)
    expect(() => aggregatePerfRows([perf({ 13: 'secret' })])).not.toThrow(/secret/)
  })
})
