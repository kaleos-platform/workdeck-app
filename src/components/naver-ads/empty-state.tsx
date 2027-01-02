import Link from 'next/link'
import { Button } from '@/components/ui/button'
import type { CollectionStatus, ConnectionStatus } from '@/lib/naver-ads/coverage'
import { mdLabel } from '@/lib/naver-ads/format'
import type { EmptyReason } from '@/lib/naver-ads/overview-core'
import { RETENTION_DAYS } from '@/lib/naver-ads/plan'
import type { Period } from '@/lib/naver-ads/view-params'
import {
  SCHEDULE_TEXT,
  backfillText,
  canCollect,
  gapsText,
  lostText,
  missingText,
} from './status-line'

const COPY: Record<EmptyReason, { title: string; description?: string }> = {
  NO_ACCOUNT: { title: '아직 수집된 광고 데이터가 없습니다' },
  BEFORE_START: { title: '이 기간은 네이버 보관 기간이 지나 볼 수 없습니다' },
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

/** 첫 수집 전이면 일정 안내, 그 뒤 수집 안 된 기간의 설명은 상태 줄과 같은 값(최근 누락은 보는 기간 안의 날만) */
function collectingText(status?: CollectionStatus, connection?: ConnectionStatus, period?: Period) {
  if (!status) return
  if (status.lastCollectedDate === null && canCollect(connection)) return SCHEDULE_TEXT
  const { backfill, gaps, lost } = status
  const missingRecent = period
    ? status.missingRecent.filter((d) => d >= period.from && d <= period.to)
    : status.missingRecent
  if (backfill) return backfillText(backfill)
  if (missingRecent.length) return missingText(missingRecent.length)
  return [gaps && gapsText(gaps), lost && lostText(lost)].filter(Boolean).join(' · ')
}

export function lastActiveLabel(p: Period): string {
  return `마지막 광고 기간 보기 (${mdLabel(p.from)}~${mdLabel(p.to)})`
}

function beforeStartText(screen: 'overview' | 'searchTerms', dataStart: string) {
  return screen === 'overview'
    ? `광고 성과는 ${mdLabel(dataStart)}부터 있습니다`
    : `검색어별 구매는 ${mdLabel(dataStart)}부터 볼 수 있습니다(네이버 보관 ${RETENTION_DAYS.SHOPPINGKEYWORD_CONVERSION_DETAIL}일)`
}

const LAST_ACTIVE_REASONS: EmptyReason[] = ['NO_ACTIVITY', 'NO_SPEND', 'BEFORE_START', 'NO_MATCH']

export function EmptyState({
  screen,
  reason,
  clearHref,
  lastActive,
  dataStart,
  status,
  connection,
  period,
}: {
  screen: 'overview' | 'searchTerms'
  reason: EmptyReason
  clearHref?: string
  lastActive?: { href: string; period: Period } | null
  dataStart?: string | null
  status?: CollectionStatus
  connection?: ConnectionStatus
  period?: Period
}) {
  const copy = reason === 'NO_MATCH' && screen === 'overview' ? OVERVIEW_NO_MATCH : COPY[reason]
  const description =
    reason === 'NOT_COLLECTED'
      ? collectingText(status, connection, period)
      : reason === 'NO_ACCOUNT'
        ? // 키 미연결·연결 실패 사유는 상태 줄 배지가 보인다
          canCollect(connection)
          ? SCHEDULE_TEXT
          : undefined
        : reason === 'BEFORE_START'
          ? dataStart && beforeStartText(screen, dataStart)
          : reason === 'NO_MATCH' && lastActive
            ? undefined // 「필터를 바꿔 보세요」는 마지막 광고 기간 버튼과 맞지 않는다
            : copy.description
  const action =
    lastActive && LAST_ACTIVE_REASONS.includes(reason)
      ? { href: lastActive.href, label: lastActiveLabel(lastActive.period) }
      : reason === 'NO_MATCH' && clearHref
        ? { href: clearHref, label: '필터 지우기' }
        : null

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
