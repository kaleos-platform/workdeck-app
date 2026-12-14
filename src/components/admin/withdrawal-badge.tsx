import { Badge } from '@/components/ui/badge'
import { WITHDRAWAL_GRACE_DAYS } from '@/lib/account/withdrawal-reasons'

const DAY_MS = 24 * 60 * 60 * 1000

export type WithdrawalStatus = 'WITHDRAWN' | 'PURGING' | null

/** 신청일 + 유예 기간 = 삭제 가능일 */
export function purgeDate(withdrawnAt: string) {
  return new Date(new Date(withdrawnAt).getTime() + WITHDRAWAL_GRACE_DAYS * DAY_MS)
}

export function isPurgeDue(withdrawnAt: string | null, now = Date.now()) {
  return Boolean(withdrawnAt) && purgeDate(withdrawnAt as string).getTime() <= now
}

function daysLeft(withdrawnAt: string) {
  return Math.max(1, Math.ceil((purgeDate(withdrawnAt).getTime() - Date.now()) / DAY_MS))
}

/** 탈퇴 상태 배지 — 탈퇴 신청(amber, 남은 일수) · 삭제 가능(red) · 삭제 진행 중. 상태가 없으면 null. */
export function WithdrawalBadge({
  status,
  withdrawnAt,
}: {
  status: WithdrawalStatus
  withdrawnAt: string | null
}) {
  if (status === 'PURGING') return <Badge variant="outline">삭제 진행 중</Badge>
  if (status !== 'WITHDRAWN') return null
  if (isPurgeDue(withdrawnAt)) {
    return (
      <Badge
        variant="outline"
        className="border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-400"
      >
        삭제 가능
      </Badge>
    )
  }
  const left = withdrawnAt ? daysLeft(withdrawnAt) : null
  return (
    <Badge
      variant="outline"
      className="border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-400"
    >
      탈퇴 신청{left !== null && ` · D-${left}`}
    </Badge>
  )
}
