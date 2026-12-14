// 체험 종료 후 미구독 업무 데이터 파기 판정 — DB 를 읽지 않는 순수 함수.
// 입력은 data-purge.ts 가 DB 에서 모아 온다. 판정 근거: docs/superpowers/plans/2026-11-30-unsubscribed-data-purge.md
import { kstDay, formatKstMonthDay, purgeEligibleAt } from '@/lib/billing/trial-days'

const DAY_MS = 86400000
const KST_OFFSET_MS = 9 * 60 * 60 * 1000
/** 안내 메일을 보낸 뒤 이만큼 지나야 지울 수 있다. */
export const NOTICE_LEAD_MS = 7 * DAY_MS

export type PurgeReason =
  | 'not_locked'
  | 'not_due'
  | 'notice_pending'
  | 'paid_before'
  | 'reserved'
  | 'charge_pending'
  | 'manual_review'
  | 'no_purger'
  | 'migration_in_progress'
  | 'not_approved'
  | 'trial_changed'
  | 'owner_withdrawing'

export type PurgeJudgeInput = {
  now: Date
  deckAppId: string
  /** SpaceDeckAccess.trialEndsAt — 없으면 체험한 적 없는 업무라 대상이 아니다. */
  trialEndsAt: Date | null
  /** resolveEntitlement 결과가 LOCKED 인가 */
  locked: boolean
  hasPurger: boolean
  /** 같은 trialEndsAt 의 PURGE_SOON 안내 중 가장 이른 발송 시각(없으면 null) */
  noticeSentAt: Date | null
  /** 그 업무에 ACTIVE·CANCEL_AT_PERIOD_END 구독 아이템이 있다 */
  hasReservedItem: boolean
  /** 그 공간의 모든 청구 */
  charges: Array<{ status: string; paymentKey: string | null; breakdown: unknown }>
  /** 공간 OWNER 중 탈퇴 신청한 사람이 있다 — 30일 유예 동안 데이터를 지우지 않는다(복구 가능해야 함) */
  ownerWithdrawing?: boolean
  /** 그 공간을 대상으로 하는 오프닝 이전 작업 상태들 */
  migrationJobStatuses: string[]
  /** 실행 단계에서만 — 승인된 원장 행. 판정 단계(후보 생성)에서는 생략. */
  approval?: { status: string; trialEndsAt: Date }
}

export type PurgeJudgement = { eligible: true } | { eligible: false; reason: PurgeReason }

const SETTLED_JOB = ['DONE', 'GRANT_MANUAL', 'HELD', 'FAILED']

/** 판정 시각과 무관한 구조 조건. 막는 사유가 있으면 반환한다. */
function structuralBlock(input: PurgeJudgeInput): PurgeReason | null {
  if (input.ownerWithdrawing) return 'owner_withdrawing'
  if (!input.trialEndsAt || !input.locked) return 'not_locked'
  if (!input.hasPurger) return 'no_purger'
  if (input.hasReservedItem) return 'reserved'
  if (input.charges.some((c) => c.status === 'PENDING')) return 'charge_pending'
  // 결제 성공 가능성이 있는 청구(FAILED 가 아니거나 paymentKey 가 있음)만 이력으로 본다.
  const counted = input.charges.filter((c) => c.status !== 'FAILED' || c.paymentKey != null)
  let paid = false
  for (const c of counted) {
    if (!Array.isArray(c.breakdown)) return 'manual_review'
    for (const line of c.breakdown) {
      const id = (line as { deckAppId?: unknown } | null)?.deckAppId
      if (typeof id !== 'string') return 'manual_review'
      if (id === input.deckAppId) paid = true
    }
  }
  if (paid) return 'paid_before'
  if (input.migrationJobStatuses.some((s) => !SETTLED_JOB.includes(s)))
    return 'migration_in_progress'
  return null
}

/** 실제로 지울 수 있는 가장 이른 시각 = max(보관 종료, 안내 발송 + 7일). 안내가 없으면 null. */
export function purgeAt(trialEndsAt: Date, noticeSentAt: Date | null): Date | null {
  if (!noticeSentAt) return null
  const lead = noticeSentAt.getTime() + NOTICE_LEAD_MS
  return new Date(Math.max(purgeEligibleAt(trialEndsAt).getTime(), lead))
}

/** 파기 판정. 후보 생성은 approval 없이, 실행 직전은 approval 을 넣어 호출한다. */
export function judge(input: PurgeJudgeInput): PurgeJudgement {
  const blocked = structuralBlock(input)
  if (blocked) return { eligible: false, reason: blocked }
  const trialEndsAt = input.trialEndsAt as Date
  if (input.approval && input.approval.trialEndsAt.getTime() !== trialEndsAt.getTime())
    return { eligible: false, reason: 'trial_changed' }
  if (input.now.getTime() < purgeEligibleAt(trialEndsAt).getTime())
    return { eligible: false, reason: 'not_due' }
  const at = purgeAt(trialEndsAt, input.noticeSentAt)
  if (!at || input.now.getTime() < at.getTime())
    return { eligible: false, reason: 'notice_pending' }
  if (input.approval && input.approval.status !== 'APPROVED' && input.approval.status !== 'RUNNING')
    return { eligible: false, reason: 'not_approved' }
  return { eligible: true }
}

export type NoticeJudgement = { noticeDue: true } | { noticeDue: false; reason: PurgeReason }

/** 사전 안내 판정 — 기한 경과(조건 3) 대신 「파기 가능 시각 - 7일」부터 보낸다. */
export function judgeNotice(
  input: Omit<PurgeJudgeInput, 'noticeSentAt' | 'approval'>
): NoticeJudgement {
  const blocked = structuralBlock({ ...input, noticeSentAt: null })
  if (blocked) return { noticeDue: false, reason: blocked }
  const eligibleAt = purgeEligibleAt(input.trialEndsAt as Date).getTime()
  if (input.now.getTime() < eligibleAt - NOTICE_LEAD_MS)
    return { noticeDue: false, reason: 'not_due' }
  return { noticeDue: true }
}

/** 안내 메일의 {파기일}·{마지막 보관일} — 실제 최초 삭제 가능 시각 max(보관 종료, 지금+7일)의 KST 날짜. */
export function noticeDates(
  trialEndsAt: Date,
  now: Date
): { purgeDate: string; lastKeepDate: string } {
  const at = Math.max(purgeEligibleAt(trialEndsAt).getTime(), now.getTime() + NOTICE_LEAD_MS)
  const dayStart = kstDay(at) * DAY_MS - KST_OFFSET_MS
  return { purgeDate: formatKstMonthDay(dayStart), lastKeepDate: formatKstMonthDay(dayStart - 1) }
}
