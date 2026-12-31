/**
 * 네이버 stat-report TSV 행 → 집계 행 (순수 함수).
 * 시간·지역·매체 등 출력에 없는 열은 합친다. 검색어는 다듬지 않는다.
 */
export class ReportFormatError extends Error {}

export type PerfRow = {
  date: string
  customerId: string
  campaignId: string
  adgroupId: string
  adId: string
  searchTerm: string
  device: string
  impressions: number
  clicks: number
  cost: number
  rankSum: number
}
export type ConvRow = {
  date: string
  customerId: string
  campaignId: string
  adgroupId: string
  adId: string
  searchTerm: string
  device: string
  convMethod: number
  convType: string
  convCount: number
  convAmount: number
}

export const VAT_INCLUDED_FROM = '2026-03-30'

/** VAT_INCLUDED_FROM 이전 비용은 VAT 별도라 ×1.1 */
export function adjustCostForVat(cost: number, date: string): number {
  return date < VAT_INCLUDED_FROM ? Math.round(cost * 1.1) : cost
}

// 오류 문구에는 행·열 번호만 넣는다(행 내용 금지).
function checkWidth(r: string[], width: number, line: number) {
  if (r.length !== width)
    throw new ReportFormatError(`${line}행: 열 수 ${r.length} (기대 ${width})`)
}

function toDate(r: string[], line: number): string {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(r[0])
  if (!m) throw new ReportFormatError(`${line}행: 날짜 형식 오류`)
  return `${m[1]}-${m[2]}-${m[3]}`
}

function toNumber(r: string[], col: number, line: number): number {
  // Number('') === 0 이라 빈 칸은 따로 거른다.
  const n = r[col].trim() === '' ? NaN : Number(r[col])
  if (!Number.isFinite(n)) throw new ReportFormatError(`${line}행 ${col}열: 숫자 형식 오류`)
  return n
}

export function aggregatePerfRows(rows: string[][]): PerfRow[] {
  const out = new Map<string, PerfRow>()
  rows.forEach((r, i) => {
    const line = i + 1
    checkWidth(r, 16, line)
    const key = {
      date: toDate(r, line),
      customerId: r[1],
      campaignId: r[2],
      adgroupId: r[3],
      adId: r[5],
      searchTerm: r[4],
      device: r[10],
    }
    const id = Object.values(key).join('\t')
    const acc = out.get(id) ?? { ...key, impressions: 0, clicks: 0, cost: 0, rankSum: 0 }
    acc.impressions += toNumber(r, 11, line)
    acc.clicks += toNumber(r, 12, line)
    acc.cost += toNumber(r, 13, line)
    acc.rankSum += toNumber(r, 14, line)
    out.set(id, acc)
  })
  return [...out.values()].map((row) => ({ ...row, cost: adjustCostForVat(row.cost, row.date) }))
}

const CONV_COLUMNS = {
  SHOPPINGKEYWORD_CONVERSION_DETAIL: { width: 15, searchTerm: 4, device: 10, convMethod: 11 },
  AD_CONVERSION: { width: 13, searchTerm: null, device: 8, convMethod: 9 },
}

export function aggregateConvRows(
  rows: string[][],
  reportType: keyof typeof CONV_COLUMNS
): ConvRow[] {
  const col = CONV_COLUMNS[reportType]
  const out = new Map<string, ConvRow>()
  rows.forEach((r, i) => {
    const line = i + 1
    checkWidth(r, col.width, line)
    // convType·건수·금액은 convMethod 바로 뒤 3열
    const key = {
      date: toDate(r, line),
      customerId: r[1],
      campaignId: r[2],
      adgroupId: r[3],
      adId: r[5],
      searchTerm: col.searchTerm === null ? '' : r[col.searchTerm],
      device: r[col.device],
      convMethod: toNumber(r, col.convMethod, line),
      convType: r[col.convMethod + 1],
    }
    const id = Object.values(key).join('\t')
    const acc = out.get(id) ?? { ...key, convCount: 0, convAmount: 0 }
    acc.convCount += toNumber(r, col.convMethod + 2, line)
    acc.convAmount += toNumber(r, col.convMethod + 3, line)
    out.set(id, acc)
  })
  return [...out.values()]
}
