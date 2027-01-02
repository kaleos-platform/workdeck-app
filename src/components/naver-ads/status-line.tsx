import { Badge } from '@/components/ui/badge'
import type { CollectionStatus, ConnectionStatus } from '@/lib/naver-ads/coverage'
import type { EmptyReason } from '@/lib/naver-ads/overview-core'
import { mdLabel } from '@/lib/naver-ads/format'
import { RETENTION_DAYS } from '@/lib/naver-ads/plan'

const TONE = {
  emerald:
    'bg-emerald-50 border-emerald-200 text-emerald-700 dark:bg-emerald-950 dark:border-emerald-800 dark:text-emerald-400',
  amber:
    'bg-amber-50 border-amber-200 text-amber-700 dark:bg-amber-950 dark:border-amber-800 dark:text-amber-400',
  red: 'bg-red-50 border-red-200 text-red-700 dark:bg-red-950 dark:border-red-800 dark:text-red-400',
  blue: 'bg-blue-50 border-blue-200 text-blue-700 dark:bg-blue-950 dark:border-blue-800 dark:text-blue-400',
  muted: 'text-muted-foreground',
}

function StatusBadge({
  tone,
  title,
  children,
}: {
  tone: keyof typeof TONE
  title?: string
  children: string
}) {
  return (
    <Badge
      variant="outline"
      className={`max-w-full shrink whitespace-normal ${TONE[tone]}`}
      title={title}
    >
      {children}
    </Badge>
  )
}

export const backfillText = ({ done, total }: { done: number; total: number }) =>
  `지난 데이터 채우는 중 ${done}/${total}`

export const missingText = (days: number) => `누락 ${days}일`
export const gapsText = (days: number) => `수집 누락 ${days}일(자동 복구 안 됨)`
export const lostText = (days: number) => `영구 누락 ${days}일`

function termConvText(starts: CollectionStatus['termConvStarts']): string {
  const retention = `(네이버 보관 ${RETENTION_DAYS.SHOPPINGKEYWORD_CONVERSION_DETAIL}일)`
  if (!starts.length) return `검색어별 구매는 아직 없음${retention}`
  const same = starts.every((s) => s.start === starts[0].start)
  const dates = same
    ? mdLabel(starts[0].start)
    : starts.map((s) => `${s.name ?? s.customerId} ${mdLabel(s.start)}`).join(' · ')
  return `검색어별 구매는 ${dates}부터${retention}`
}

export const SCHEDULE_TEXT =
  '광고 데이터는 매일 새벽 4시~7시에 자동으로 받습니다. 첫 수집 뒤 지난 1년 중 광고한 날을 며칠에 걸쳐 채웁니다.'

export const NO_CREDENTIAL_TEXT = 'API 키 미연결 — 설정에서 네이버 검색광고를 연결하세요'

export const FAILED_TEXT = '연결 실패 — 설정에서 API 키를 확인하세요'

/** 수집이 실제로 돌 연결 상태. 아니면 일정 문구를 숨긴다 */
export const canCollect = (c?: ConnectionStatus) => c?.state === 'OK' || c?.state === 'CHECKING'

/** 상태 줄에 일정 문구를 둘지. 빈 상태가 이미 일정을 보이면 숨긴다(화면당 한 번) */
export function showScheduleLine({
  empty,
  status,
  connection,
}: {
  empty: EmptyReason | null
  status: CollectionStatus
  connection: ConnectionStatus
}) {
  const firstPending = status.lastCollectedDate === null
  const emptyCarriesSchedule = empty === 'NO_ACCOUNT' || (empty === 'NOT_COLLECTED' && firstPending)
  return (
    canCollect(connection) && (firstPending || status.backfill !== null) && !emptyCarriesSchedule
  )
}

function connectionBadge(c: ConnectionStatus): { tone: keyof typeof TONE; text: string } {
  switch (c.state) {
    case 'NO_CREDENTIAL':
      return { tone: 'red', text: NO_CREDENTIAL_TEXT }
    case 'FAILED':
      return { tone: 'red', text: FAILED_TEXT }
    case 'CHECKING':
      return { tone: 'blue', text: '연결 확인 중' }
    case 'OK': {
      const campaigns = c.shoppingCampaigns ? ` · 쇼핑검색 캠페인 ${c.shoppingCampaigns}개` : ''
      return {
        tone: 'emerald',
        text: `연결됨 · 계정 ${c.accounts}개 · ${mdLabel(c.verifiedDate)} 확인${campaigns}`,
      }
    }
  }
}

export function StatusLine({
  status,
  connection,
  showSchedule,
}: {
  status: CollectionStatus
  connection: ConnectionStatus
  showSchedule: boolean
}) {
  const { lastCollectedDate, missingRecent, backfill, retrying, gaps, lost } = status
  const link = connectionBadge(connection)
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2 text-xs tabular-nums">
        <StatusBadge tone={link.tone}>{link.text}</StatusBadge>
        {lastCollectedDate ? (
          <StatusBadge tone="emerald">{`마지막 수집 ${mdLabel(lastCollectedDate)}`}</StatusBadge>
        ) : (
          <StatusBadge tone="muted">아직 수집 전</StatusBadge>
        )}
        {missingRecent.length > 0 && (
          <StatusBadge tone="amber" title={missingRecent.map(mdLabel).join(', ')}>
            {missingText(missingRecent.length)}
          </StatusBadge>
        )}
        {backfill && <StatusBadge tone="blue">{backfillText(backfill)}</StatusBadge>}
        {retrying > 0 && (
          <StatusBadge tone="amber">{`수집 실패 ${retrying}일 재시도 중`}</StatusBadge>
        )}
        {gaps > 0 && <StatusBadge tone="red">{gapsText(gaps)}</StatusBadge>}
        {lost > 0 && (
          <StatusBadge tone="red" title="네이버 보관 기간이 지나 다시 받을 수 없습니다">
            {lostText(lost)}
          </StatusBadge>
        )}
        <StatusBadge tone="muted">{termConvText(status.termConvStarts)}</StatusBadge>
      </div>
      {showSchedule && <p className="text-xs text-muted-foreground">{SCHEDULE_TEXT}</p>}
    </div>
  )
}

export function UnsyncedNotice({ campaigns }: { campaigns: number }) {
  if (!campaigns) return null
  return (
    <p className="text-xs text-amber-700 dark:text-amber-400">
      {`캠페인 정보가 아직 없는 캠페인 ${campaigns}개(다음 수집 때 반영)`}
    </p>
  )
}
