import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'

export type InquiryStatus =
  | 'NEEDS_REPLY'
  | 'DRAFT_READY'
  | 'ON_HOLD'
  | 'REPLIED'
  | 'RESOLVED_NO_REPLY'
  | 'SPAM_SUSPECTED'

export const INQUIRY_STATUS_LABELS: Record<InquiryStatus, string> = {
  NEEDS_REPLY: '답장 필요',
  DRAFT_READY: '초안 준비',
  ON_HOLD: '보류',
  REPLIED: '답장 완료',
  RESOLVED_NO_REPLY: '처리 완료',
  SPAM_SUSPECTED: '스팸 의심',
}

/** 목록 필터 = 상태 + 묶음(OPEN 진행 중, ALL 스팸 제외 전체) */
export type InquiryInboxFilter = InquiryStatus | 'OPEN' | 'ALL'

// 탭 순서 = 담당자가 보는 순서(진행 중이 기본). 스팸 의심은 탭이 아니라 오른쪽 링크로 둔다
export const INQUIRY_INBOX_TABS: {
  value: InquiryInboxFilter
  label: string
  group: 'open' | 'closed'
}[] = [
  { value: 'OPEN', label: '진행 중', group: 'open' },
  { value: 'NEEDS_REPLY', label: '답장 필요', group: 'open' },
  { value: 'DRAFT_READY', label: '초안 준비', group: 'open' },
  { value: 'ON_HOLD', label: '보류', group: 'open' },
  { value: 'REPLIED', label: '답장 완료', group: 'closed' },
  { value: 'RESOLVED_NO_REPLY', label: '처리 완료', group: 'closed' },
  { value: 'ALL', label: '전체', group: 'closed' },
]

const STATUS_STYLE: Partial<Record<InquiryStatus, string>> = {
  NEEDS_REPLY:
    'bg-amber-50 border-amber-200 text-amber-700 dark:bg-amber-950 dark:border-amber-800 dark:text-amber-400',
  DRAFT_READY:
    'bg-blue-50 border-blue-200 text-blue-700 dark:bg-blue-950 dark:border-blue-800 dark:text-blue-400',
  // ON_HOLD: 새 색조를 쓰지 않는 무채색 outline(스타일 없음)
  REPLIED:
    'bg-emerald-50 border-emerald-200 text-emerald-700 dark:bg-emerald-950 dark:border-emerald-800 dark:text-emerald-400',
  RESOLVED_NO_REPLY: 'bg-muted text-muted-foreground',
  SPAM_SUSPECTED:
    'bg-red-50 border-red-200 text-red-700 dark:bg-red-950 dark:border-red-800 dark:text-red-400',
}

/** 접수 후 경과 시간 표기(대기 시간 열) */
export function formatInquiryWait(ms: number): string {
  const min = Math.floor(ms / 60e3)
  if (min < 1) return '1분 미만'
  if (min < 60) return `${min}분`
  const hours = Math.floor(min / 60)
  if (hours < 24) return `${hours}시간`
  const days = Math.floor(hours / 24)
  const rest = hours % 24
  return rest ? `${days}일 ${rest}시간` : `${days}일`
}

export function InquiryStatusBadge({ status }: { status: InquiryStatus }) {
  const label = INQUIRY_STATUS_LABELS[status] ?? status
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
