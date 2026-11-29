import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'

export type InquiryStatus =
  | 'NEEDS_REPLY'
  | 'DRAFT_READY'
  | 'REPLIED'
  | 'RESOLVED_NO_REPLY'
  | 'SPAM_SUSPECTED'

// 탭 순서 = 담당자가 보는 순서(답장 필요가 기본)
export const INQUIRY_STATUS_TABS: { value: InquiryStatus; label: string }[] = [
  { value: 'NEEDS_REPLY', label: '답장 필요' },
  { value: 'DRAFT_READY', label: '초안 준비' },
  { value: 'REPLIED', label: '답장 완료' },
  { value: 'RESOLVED_NO_REPLY', label: '처리 완료' },
  { value: 'SPAM_SUSPECTED', label: '스팸 의심' },
]

const STATUS_STYLE: Record<InquiryStatus, string> = {
  NEEDS_REPLY:
    'bg-amber-50 border-amber-200 text-amber-700 dark:bg-amber-950 dark:border-amber-800 dark:text-amber-400',
  DRAFT_READY:
    'bg-blue-50 border-blue-200 text-blue-700 dark:bg-blue-950 dark:border-blue-800 dark:text-blue-400',
  REPLIED:
    'bg-emerald-50 border-emerald-200 text-emerald-700 dark:bg-emerald-950 dark:border-emerald-800 dark:text-emerald-400',
  RESOLVED_NO_REPLY: 'bg-muted text-muted-foreground',
  SPAM_SUSPECTED:
    'bg-red-50 border-red-200 text-red-700 dark:bg-red-950 dark:border-red-800 dark:text-red-400',
}

export function InquiryStatusBadge({ status }: { status: InquiryStatus }) {
  const label = INQUIRY_STATUS_TABS.find((t) => t.value === status)?.label ?? status
  return (
    <Badge variant="outline" className={cn(STATUS_STYLE[status])}>
      {label}
    </Badge>
  )
}

export const SPAM_REASON_LABELS: Record<string, string> = {
  honeypot: '숨은 입력칸이 채워짐',
  too_fast: '너무 빨리 제출됨',
  token_invalid: '폼 확인 토큰이 올바르지 않음',
  token_expired: '폼 확인 토큰 만료',
  consecutive: '짧은 시간 안에 연속 제출',
}

export function formatInquiryDateTime(iso: string): string {
  const d = new Date(iso)
  return d.toLocaleString('ko-KR', {
    ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' as const }),
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}
