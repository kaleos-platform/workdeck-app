/** 화면 표기. null(알 수 없음·계산 불가) → 「—」 변환은 여기서만 한다. */
export const DASH = '—'

export function count(n: number | null): string {
  return n === null ? DASH : n.toLocaleString('ko-KR')
}

export function won(n: number | null): string {
  return n === null ? DASH : `${count(n)}원`
}

export function pct(n: number | null): string {
  return n === null ? DASH : `${count(Math.round(n))}%`
}

/** 클릭률·전환율처럼 작은 비율: 소수 첫째 자리 */
export function rate(n: number | null): string {
  return n === null ? DASH : `${n.toFixed(1)}%`
}

/** '2027-01-01' → '1월 1일' */
export function mdLabel(ymd: string): string {
  const [, month, day] = ymd.split('-').map(Number)
  return `${month}월 ${day}일`
}

export const CONV_METHOD_HELP: { direct: string; indirect: string; sourceUrl: string } = {
  direct: '광고를 클릭하고 30분 안에 일어난 전환입니다.',
  indirect:
    '광고를 클릭하고 30분이 지난 뒤, 계정에 설정한 전환 추적 기간(7~20일) 안에 일어난 전환입니다.',
  sourceUrl: 'https://www.i-boss.co.kr/ab-74577-287',
}
