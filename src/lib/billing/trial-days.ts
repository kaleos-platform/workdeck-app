// 체험 기간 날짜 계산 순수 함수 — 화면(billing-shared)과 서버(체험 종료 안내 메일)가 공유한다.
// 체험 종료 시각 trialEndsAt 은 exclusive(그 시각부터 잠김)이고 날짜는 모두 KST 기준이다.

const KST_OFFSET_MS = 9 * 60 * 60 * 1000
const DAY_MS = 86400000

export const kstDay = (ms: number) => Math.floor((ms + KST_OFFSET_MS) / DAY_MS)

/** KST 달력 값 — UTC getter 로 읽는다 */
function kst(ms: number) {
  const d = new Date(ms + KST_OFFSET_MS)
  return {
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    min: d.getUTCMinutes(),
  }
}

const isKstMidnight = (ms: number) => (ms + KST_OFFSET_MS) % DAY_MS === 0

/** 체험 종료까지 남은 날 (KST 날짜 기준, 마지막 이용일이 0). 화면 D-Day 와 같은 계산. */
export function trialDaysLeft(endMs: number, nowMs: number): number {
  return kstDay(endMs - 1) - kstDay(nowMs)
}

/**
 * 체험 종료 후 첫 결제가 실제로 일어나는 날. 정기결제 cron 이 매일 00:00 UTC(09:00 KST)에 돌아
 * 체험 종료 시각 이후 첫 실행에서 결제한다(vercel.json `/api/cron/billing-charge`).
 */
export function firstChargeAfterTrial(trialEndsAt: string | Date): string {
  const end = new Date(trialEndsAt)
  const run = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate()))
  if (run.getTime() < end.getTime()) run.setUTCDate(run.getUTCDate() + 1)
  return run.toISOString()
}

/** 시각 표기 — 정각이면 「H시」, 아니면 「H시 m분」 */
function clock(ms: number): string {
  const { hour, min } = kst(ms)
  return min ? `${hour}시 ${min}분` : `${hour}시`
}

/** 「12월 3일까지」 — 00:00 KST 종료는 마지막 이용일, 하루 중간 종료는 「M월 D일 H시까지」 */
export function formatTrialUntil(end: Date): string {
  const ms = end.getTime()
  if (isKstMidnight(ms)) {
    const { month, day } = kst(ms - 1)
    return `${month}월 ${day}일까지`
  }
  const { month, day } = kst(ms)
  return `${month}월 ${day}일 ${clock(ms)}까지`
}

/** 「12월 4일부터」 — 잠김 시작. 하루 중간 종료는 「M월 D일 H시부터」 */
export function formatLockFrom(end: Date): string {
  const ms = end.getTime()
  const { month, day } = kst(ms)
  return isKstMidnight(ms) ? `${month}월 ${day}일부터` : `${month}월 ${day}일 ${clock(ms)}부터`
}

/** 「M월 D일」 (KST) */
export function formatKstMonthDay(ms: number): string {
  const { month, day } = kst(ms)
  return `${month}월 ${day}일`
}

/** 보관이 끝나 파기할 수 있게 되는 시각 = (체험 종료 KST 날짜 + 30일) 다음 날 00:00 KST */
export function purgeEligibleAt(end: Date): Date {
  const day = kstDay(end.getTime()) + 31
  return new Date(day * DAY_MS - KST_OFFSET_MS)
}

/** 마지막 보관일 「M월 D일」 — purgeEligibleAt 하루 전. 메일·화면 표기. */
export function retentionUntil(end: Date): string {
  return formatKstMonthDay(purgeEligibleAt(end).getTime() - 1)
}
