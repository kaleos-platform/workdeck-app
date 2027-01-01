import Link from 'next/link'
import { Button } from '@/components/ui/button'
import type { CollectionStatus, ConnectionStatus } from '@/lib/naver-ads/coverage'
import type { EmptyReason } from '@/lib/naver-ads/overview-core'
import {
  FAILED_TEXT,
  NO_CREDENTIAL_TEXT,
  SCHEDULE_TEXT,
  backfillText,
  canCollect,
  gapsText,
  lostText,
  missingText,
} from './status-line'

const COPY: Record<EmptyReason, { title: string; description?: string }> = {
  NO_ACCOUNT: { title: '아직 수집된 광고 데이터가 없습니다' },
  NOT_COLLECTED: { title: '이 기간은 아직 수집되지 않았습니다' },
  NO_ACTIVITY: {
    title: '이 기간에는 광고 노출이 없었습니다',
    description: '광고가 꺼져 있었거나 노출되지 않았습니다',
  },
  NO_SPEND: {
    title: '이 기간에는 광고비와 구매가 없었습니다',
    description: '노출 수는 확인되지 않은 날이 있을 수 있습니다',
  },
  NO_MATCH: {
    title: '조건에 맞는 검색어가 없습니다',
    description: '검색어나 필터를 바꿔 보세요',
  },
}
const OVERVIEW_NO_MATCH = {
  title: '조건에 맞는 광고 데이터가 없습니다',
  description: '필터를 바꿔 보세요',
}

/** 첫 수집 전이면 일정 안내, 그 뒤 수집 안 된 기간의 설명은 상태 줄과 같은 값 */
function collectingText(status?: CollectionStatus, connection?: ConnectionStatus) {
  if (!status) return
  if (status.lastCollectedDate === null && canCollect(connection)) return SCHEDULE_TEXT
  const { backfill, missingRecent, gaps, lost } = status
  if (backfill) return backfillText(backfill)
  if (missingRecent.length) return missingText(missingRecent.length)
  return [gaps && gapsText(gaps), lost && lostText(lost)].filter(Boolean).join(' · ')
}

export function EmptyState({
  screen,
  reason,
  clearHref,
  widerHref,
  status,
  connection,
}: {
  screen: 'overview' | 'searchTerms'
  reason: EmptyReason
  clearHref?: string
  widerHref?: string
  status?: CollectionStatus
  connection?: ConnectionStatus
}) {
  const copy = reason === 'NO_MATCH' && screen === 'overview' ? OVERVIEW_NO_MATCH : COPY[reason]
  const description =
    reason === 'NOT_COLLECTED'
      ? collectingText(status, connection)
      : reason === 'NO_ACCOUNT'
        ? connection?.state === 'NO_CREDENTIAL'
          ? NO_CREDENTIAL_TEXT
          : connection?.state === 'FAILED'
            ? FAILED_TEXT
            : SCHEDULE_TEXT
        : copy.description
  const action =
    reason === 'NO_MATCH'
      ? clearHref && { href: clearHref, label: '필터 지우기' }
      : (reason === 'NO_ACTIVITY' || reason === 'NO_SPEND') &&
        widerHref && { href: widerHref, label: '90일로 보기' }

  return (
    <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-12 text-center">
      <p className="text-sm font-medium">{copy.title}</p>
      {description && <p className="text-sm text-muted-foreground">{description}</p>}
      {action && (
        <Button asChild variant="outline" size="sm">
          <Link href={action.href}>{action.label}</Link>
        </Button>
      )}
    </div>
  )
}
