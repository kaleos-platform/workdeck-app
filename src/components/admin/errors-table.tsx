'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ArrowDown, ArrowUp, ArrowUpDown, ExternalLink } from 'lucide-react'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { fetchWithMfa, redirectIfMfaRequired } from '@/lib/auth/mfa-client'
import {
  analysisIssueUrl,
  analyzeFailGroup,
  analyzeFailText,
  analyzeRetry,
  CATEGORY_LABELS,
  GROUP_LABELS,
  isApprovable,
  isUntilPassed,
  msUntilNextRun,
  reasonText,
  AUTOFIX_RUN_KST,
  type HistoryEntry,
  type PreviewLink,
  STAGE_LABELS,
  UNFIXABLE_REASONS,
  triageReason,
  type AutofixKind,
  type AutofixState,
  type Stage,
  type Triage,
  type UrgentState,
  URGENT_QUIET_MS,
} from '@/lib/sentry/autofix-status'

export type ErrorRow = {
  id: string
  shortId: string
  title: string
  culprit: string
  permalink: string
  count: number
  userCount: number
  firstSeen: string
  lastSeen: string
  service: 'web' | 'worker'
  autofix: AutofixState
  triage: Triage | null
  stage: Stage
  urgent: UrgentState
  // 수정 요청 대기(분석 메모는 제외하고 판단) — 분석 단계여도 요청이 대기 중이면 표시한다
  fixPending: boolean
  fixRequestAt?: string
  fixRunnerAfter: boolean
  fixUrgent: boolean
  // 처리 이력(시간순, 최근 20건)
  history: HistoryEntry[]
  // 서명 검증을 통과하고 ready 의 id·sha 와 같은 수정안 미리보기(비공개 이슈)
  preview?: PreviewLink
}

export type Summary = {
  total: number
  approval: number
  confirm: number
  unfixable?: number
  ignore: number
  p1: number
}

type Props = {
  rows: ErrorRow[]
  service: 'all' | 'web' | 'worker'
  stage: Stage | 'all'
  priority?: 'P1'
  summary: Summary
  counts: { web: number; worker: number }
  lastActivity: { at: string; shortId: string; kind: AutofixKind } | null
  // 긴급 칸에 쓸 행(단계·우선순위 필터와 무관). 생략하면 rows 에서 고른다
  urgentRows?: ErrorRow[]
  urgentTruncated?: boolean
}

type Action =
  | 'request'
  | 'skip'
  | 'approve'
  | 'analyze'
  | 'urgent'
  | 'urgent-clear'
  | 'request-urgent'

const ACTION_DONE: Partial<Record<Action, string>> = {
  request: '수정을 요청했습니다',
  analyze: '분석을 요청했습니다',
  approve: 'PR 올리기를 승인했습니다',
  urgent: '긴급으로 지정했습니다',
  'urgent-clear': '긴급을 해제했습니다',
  'request-urgent': '즉시 수정을 요청했습니다',
}

const hasAnalysisRecord = (r: ErrorRow) =>
  ['analyze-request', 'analyzing', 'analyzed', 'analyze-failed'].includes(r.autofix.kind)

// 수정이 이미 진행 중이거나 승인 대기·PR 단계면 즉시 수정을 숨긴다
const fixInProgress = (r: ErrorRow) =>
  ['running', 'ready', 'pr'].includes(r.autofix.kind) || r.stage === 'approval'

const kstTime = (iso: string) =>
  new Date(iso).toLocaleTimeString('ko-KR', {
    timeZone: 'Asia/Seoul',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })

function UrgentPanel({
  rows,
  truncated,
  busyId,
  onAct,
  onClear,
}: {
  rows: ErrorRow[]
  truncated: boolean
  busyId: string | null
  onAct: (row: ErrorRow, action: Action) => void
  onClear: (row: ErrorRow) => void
}) {
  if (rows.length === 0) return null
  return (
    <section
      aria-label="긴급"
      className="flex flex-col gap-2 rounded-md border border-destructive/40 p-3"
    >
      <h2 className="text-sm font-semibold text-destructive">긴급 ({rows.length})</h2>
      {truncated && (
        <p className="text-xs text-amber-700 dark:text-amber-400">긴급 후보 일부만 확인</p>
      )}
      <ul className="flex flex-col gap-3">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-col gap-1.5 text-sm">
            <span className="font-medium break-words">{r.title}</span>
            <span className="text-xs text-muted-foreground" suppressHydrationWarning>
              사용자 {r.userCount}명{r.urgent.since && ` · 감지 ${kstTime(r.urgent.since)}`} ·{' '}
              {r.fixPending ? '수정 요청됨' : STAGE_LABELS[r.stage]}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {!hasAnalysisRecord(r) && (
                <Button
                  size="sm"
                  className="h-11 sm:h-8"
                  disabled={busyId === r.id}
                  onClick={() => onAct(r, 'analyze')}
                >
                  즉시 분석
                </Button>
              )}
              {isUrgentFixWaiting(r) ? (
                <span className="text-xs text-muted-foreground">즉시 수정 대기 · 10분 안 시작</span>
              ) : (
                !fixInProgress(r) && (
                  <>
                    {r.fixPending && (
                      <span className="text-xs text-muted-foreground">
                        정기 수정 대기({AUTOFIX_RUN_KST})
                      </span>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-11 sm:h-8"
                      disabled={busyId === r.id}
                      onClick={() => onAct(r, 'request-urgent')}
                    >
                      즉시 수정
                    </Button>
                  </>
                )
              )}
              <Button
                size="sm"
                variant="outline"
                className="h-11 sm:h-8"
                disabled={busyId === r.id}
                onClick={() => onClear(r)}
              >
                긴급 해제
              </Button>
              <a
                href={r.permalink}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-11 items-center text-xs text-primary hover:underline sm:min-h-0"
              >
                Sentry ↗
              </a>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}

const KIND_LABELS: Record<AutofixKind, string> = {
  none: '없음',
  request: '요청됨',
  running: '진행 중',
  pr: 'PR',
  analysis: '분석만',
  failed: '실패',
  skip: '제외',
  ready: '승인 대기',
  approve: '승인됨',
  'analyze-request': '분석 요청됨',
  analyzing: '분석 중',
  analyzed: '분석 완료',
  'analyze-failed': '분석 실패',
}

const VERDICT_LABELS = { fix: '고칠 것', watch: '지켜볼 것', ignore: '무시' } as const
const CONF_LABELS = { high: '높음', mid: '중간', low: '낮음' } as const

const PRIORITY_LABELS = { P1: 'P1 높음', P2: 'P2 중간', P3: 'P3 낮음' } as const
const PRIORITY_CLASS = {
  P1: 'border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300',
  P2: 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-400',
  P3: '',
} as const
const ACT_LABELS = { fix: '자동 수정', confirm: '확인 필요', ignore: '제외' } as const

function relativeTime(iso: string) {
  const sec = Math.max(0, (Date.now() - Date.parse(iso)) / 1000)
  if (sec < 60) return '방금 전'
  if (sec < 3600) return `${Math.floor(sec / 60)}분 전`
  if (sec < 86400) return `${Math.floor(sec / 3600)}시간 전`
  return `${Math.floor(sec / 86400)}일 전`
}

type SortKey = 'priority' | 'title' | 'service' | 'count' | 'userCount' | 'lastSeen' | 'stage'
type SortDir = 'asc' | 'desc'

const SORT_VALUE: Record<SortKey, (r: ErrorRow) => string | number> = {
  priority: (r) => (r.triage ? Number(r.triage.p.slice(1)) : 4),
  title: (r) => r.title,
  service: (r) => r.service,
  count: (r) => r.count,
  userCount: (r) => r.userCount,
  lastSeen: (r) => Date.parse(r.lastSeen) || 0,
  stage: (r) => STAGE_LABELS[r.stage],
}
// 숫자·시각은 큰 값부터, 글자는 가나다순부터
const DESC_FIRST: SortKey[] = ['count', 'userCount', 'lastSeen']

function SortHead({
  label,
  k,
  sort,
  dir,
  onSort,
  className,
}: {
  label: string
  k: SortKey
  sort: SortKey | null
  dir: SortDir
  onSort: (k: SortKey) => void
  className?: string
}) {
  const active = sort === k
  const Icon = !active ? ArrowUpDown : dir === 'asc' ? ArrowUp : ArrowDown
  return (
    <TableHead
      className={className}
      aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}
    >
      <button
        type="button"
        onClick={() => onSort(k)}
        className="inline-flex items-center gap-1 hover:text-foreground"
      >
        {label}
        <Icon className={active ? 'size-3.5' : 'size-3.5 opacity-40'} />
      </button>
    </TableHead>
  )
}

function PriorityBadge({ triage }: { triage: Triage | null }) {
  if (!triage) return <Badge variant="outline">판단 전</Badge>
  return (
    <Badge
      variant={triage.p === 'P3' ? 'secondary' : 'outline'}
      className={PRIORITY_CLASS[triage.p]}
    >
      {PRIORITY_LABELS[triage.p]}
    </Badge>
  )
}

// 사람이 처리할 단계(확인 필요·승인 대기) 강조 — DESIGN.md §2.2 주의 색
const ATTENTION =
  'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-400'
const ATTENTION_CHIP = `${ATTENTION} hover:bg-amber-100 hover:text-amber-800 dark:hover:bg-amber-900`

// 러너가 멈춰 until 이 지난 running · analyzing 은 다시 조작할 수 있게 한다
const isStale = (r: ErrorRow) =>
  (r.autofix.kind === 'running' || r.autofix.kind === 'analyzing') && isUntilPassed(r.autofix)

// 처리 단계 표시 — 표 셀(linked: PR·이슈 링크)과 모바일 행(링크 없음, 행 전체가 버튼)이 공유한다.
function StageBadge({ row: r, linked = false }: { row: ErrorRow; linked?: boolean }) {
  const stale = isStale(r)
  const pr = r.stage === 'pr' && r.autofix.prUrl
  const issue = r.stage === 'analyzed' && r.autofix.issueNumber
  const prBadge = pr ? (
    <Badge variant="secondary">PR #{r.autofix.prUrl!.split('/').pop()} ↗</Badge>
  ) : null
  const issueBadge = issue ? (
    <Badge variant="secondary">
      {VERDICT_LABELS[r.autofix.verdict ?? 'watch']} · 이슈 #{r.autofix.issueNumber} ↗
    </Badge>
  ) : null
  if (pr) {
    return linked ? (
      <a
        href={r.autofix.prUrl!}
        target="_blank"
        rel="noreferrer"
        onClick={(e) => e.stopPropagation()}
      >
        {prBadge}
      </a>
    ) : (
      prBadge
    )
  }
  if (issue) {
    return linked ? (
      <a
        href={analysisIssueUrl(r.autofix.issueNumber!)}
        target="_blank"
        rel="noreferrer"
        onClick={(e) => e.stopPropagation()}
      >
        {issueBadge}
      </a>
    ) : (
      issueBadge
    )
  }
  if (r.stage === 'unjudged') return <>—</>
  const badge = (
    <Badge
      variant={r.stage === 'failed' ? 'destructive' : 'secondary'}
      className={
        r.stage === 'approval' || r.stage === 'confirm' || r.stage === 'unfixable'
          ? ATTENTION
          : undefined
      }
    >
      {stale
        ? r.stage === 'analyzing'
          ? '분석 중(만료)'
          : '진행 중(만료)'
        : r.stage === 'approval' && !isApprovable(r.autofix)
          ? '검증 실패'
          : r.stage === 'approval' && !r.preview
            ? '수정안 내용 미게시'
            : r.stage === 'unfixable'
              ? `${STAGE_LABELS.unfixable} · ${UNFIXABLE_REASONS[r.autofix.reason!].short}`
              : STAGE_LABELS[r.stage]}
    </Badge>
  )
  if (r.stage !== 'approval' || !r.preview) return badge
  return (
    <span className="inline-flex items-center gap-1">
      {badge}
      {linked && (
        <a
          href={analysisIssueUrl(r.preview.issue)}
          target="_blank"
          rel="noreferrer"
          aria-label={`수정안 보기 (비공개 이슈 #${r.preview.issue})`}
          onClick={(e) => e.stopPropagation()}
        >
          <ExternalLink className="size-3.5 text-muted-foreground" />
        </a>
      )}
    </span>
  )
}

// 승인은 검증·리뷰 통과 + 수정안 내용이 비공개 이슈에 게시된 경우만
const canShowApprove = (r: ErrorRow) => isApprovable(r.autofix) && !!r.preview

const FIX_DELAY_MS = 86_400_000

// 즉시 수정 러너는 03:15~06:30 KST 에 시작하지 않고, 긴급 요청은 24시간 뒤 만료된다
const inUrgentBlackoutKst = (now: number) => {
  const m = (Math.floor(now / 60_000) + 9 * 60) % (24 * 60)
  return m >= 3 * 60 + 15 && m < 6 * 60 + 30
}

const isUrgentFixWaiting = (r: ErrorRow, now: number = Date.now()) =>
  r.fixPending &&
  r.fixUrgent &&
  !!r.fixRequestAt &&
  now - Date.parse(r.fixRequestAt) < FIX_DELAY_MS &&
  !inUrgentBlackoutKst(now)

const isFixDelayed = (r: ErrorRow) =>
  !!r.fixRequestAt && !r.fixRunnerAfter && Date.now() - Date.parse(r.fixRequestAt) > FIX_DELAY_MS

// 수정 요청 대기 안내 — 정기 처리 시각·상한과 지연 경고. 개별 처리 시각을 약속하지 않는다
function FixPendingNote({ row: r }: { row: ErrorRow }) {
  if (!r.fixPending) return null
  const delayed = isFixDelayed(r)
  const hours = Math.max(1, Math.round(msUntilNextRun() / 3_600_000))
  return (
    <span className="flex flex-col gap-0.5 text-xs text-muted-foreground" suppressHydrationWarning>
      <span>
        {r.stage !== 'requested' && '수정 요청됨 · '}정기 처리 매일 {AUTOFIX_RUN_KST} 시작 · 요청 건
        우선, 한 번에 최대 3건
      </span>
      <span suppressHydrationWarning>다음 처리 약 {hours}시간 뒤</span>
      {delayed && (
        <span className="font-medium text-amber-700 dark:text-amber-400">
          지연 — 러너 상태 확인 필요
        </span>
      )}
    </span>
  )
}

const historyTime = (iso: string) =>
  new Date(iso).toLocaleString('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })

function actionsFor(r: ErrorRow, inSheet = false): { action: Action; label: string }[] {
  const request = { action: 'request' as const, label: '수정 요청' }
  const skip = { action: 'skip' as const, label: '제외' }
  const analyze = { action: 'analyze' as const, label: '분석 요청' }
  const retry = { action: 'analyze' as const, label: '다시 요청' }
  switch (r.stage) {
    case 'confirm':
      return inSheet ? [analyze, request, skip] : [analyze, skip]
    // 제한 분석으로 스택 없이도 분석할 수 있다. 수정 요청은 재시도 억제를 무시하고 다시 시도
    case 'unfixable':
      return [analyze, request, skip]
    case 'analyze-requested':
      return [skip]
    case 'analyzing':
      return isStale(r) ? [retry] : []
    case 'analyze-failed':
      return analyzeRetry(r.history, r.autofix.reason).retry ? [retry, skip] : [skip]
    case 'analyzed':
      return r.autofix.verdict === 'fix'
        ? [request, skip]
        : r.autofix.verdict === 'ignore'
          ? [{ action: 'skip', label: '제외 확정' }]
          : [skip]
    case 'approval':
      return canShowApprove(r) ? [{ action: 'approve', label: 'PR 올리기' }, skip] : [request, skip]
    case 'ignore-suggested':
      return [{ action: 'skip', label: '제외 확정' }, request]
    case 'approved':
    case 'pr':
      return []
    case 'running':
      return isStale(r) ? [request, skip] : []
    case 'requested':
      return [skip]
    case 'skipped':
      return [request]
    default:
      return [request, skip]
  }
}

function ActionButtons({
  row,
  busy,
  onAct,
  inSheet,
}: {
  row: ErrorRow
  busy: boolean
  onAct: (row: ErrorRow, action: Action) => void
  inSheet?: boolean
}) {
  const list = actionsFor(row, inSheet)
  if (list.length === 0) return null
  return (
    <div className={inSheet ? 'flex flex-wrap gap-2' : 'flex gap-2'}>
      {list.map((a) => (
        <Button
          key={a.action}
          size="sm"
          className={inSheet ? 'h-11 sm:h-8' : undefined}
          variant={a.action === 'approve' || a.action === 'analyze' ? 'default' : 'outline'}
          disabled={busy}
          onClick={(e) => {
            e.stopPropagation()
            onAct(row, a.action)
          }}
        >
          {a.label}
        </Button>
      ))}
    </div>
  )
}

// 조회 상한(25)에 걸린 목록이 있으면 + 를 붙인다
const countLabel = (n: number, capped: boolean) => `${n}${capped ? '+' : ''}`

export function ErrorsTable({
  rows,
  service,
  stage,
  priority,
  summary,
  counts,
  lastActivity,
  urgentRows,
  urgentTruncated = false,
}: Props) {
  const router = useRouter()
  const [clearTarget, setClearTarget] = useState<ErrorRow | null>(null)
  const urgentList = urgentRows ?? rows.filter((r) => r.urgent.active)
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  // null = 서버 순서(우선순위 → 사용자 많은 순 → 발생 많은 순)
  const [sort, setSort] = useState<SortKey | null>(null)
  const [dir, setDir] = useState<SortDir>('desc')

  function onSort(k: SortKey) {
    if (k === sort) setDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    else {
      setSort(k)
      setDir(DESC_FIRST.includes(k) ? 'desc' : 'asc')
    }
  }

  const sorted = useMemo(() => {
    if (!sort) return rows
    const v = SORT_VALUE[sort]
    const sign = dir === 'asc' ? 1 : -1
    return [...rows].sort((a, b) => {
      const x = v(a)
      const y = v(b)
      const c =
        typeof x === 'number' && typeof y === 'number'
          ? x - y
          : String(x).localeCompare(String(y), 'ko')
      return c * sign
    })
  }, [rows, sort, dir])

  // stage·priority 는 null 로 넘기면 해제, 생략하면 유지
  function go(next: { service?: string; stage?: string | null; priority?: string | null }) {
    const params = new URLSearchParams()
    const s = next.service ?? service
    const st = next.stage === undefined ? stage : (next.stage ?? 'all')
    const pr = next.priority === undefined ? priority : next.priority
    if (s !== 'all') params.set('service', s)
    if (st !== 'all') params.set('stage', st)
    if (pr) params.set('priority', pr)
    const qs = params.toString()
    router.push(qs ? `/admin/errors?${qs}` : '/admin/errors')
  }

  async function act(row: ErrorRow, action: Action) {
    setPendingId(row.id)
    try {
      const res = await fetchWithMfa(`/api/admin/errors/${row.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          action === 'approve' ? { action, id: row.autofix.id, sha: row.autofix.sha } : { action }
        ),
      })
      if (await redirectIfMfaRequired(res)) return
      if (res.status === 409) {
        toast.error(
          action === 'request-urgent' || action === 'urgent-clear'
            ? '긴급 상태가 바뀌었습니다. 새로고침 후 다시 확인하세요'
            : '수정안이 바뀌었습니다. 새로고침 후 다시 확인하세요'
        )
        return
      }
      if (!res.ok) {
        toast.error('처리하지 못했습니다. 잠시 후 다시 시도해 주세요')
        return
      }
      const data = await res.json?.().catch(() => null)
      if (data?.skipped && action === 'request-urgent') {
        toast.info('이미 즉시 수정이 요청되어 있습니다')
        router.refresh()
        return
      }
      toast.success(ACTION_DONE[action] ?? '제외했습니다')
      setOpenId(null)
      router.refresh()
    } catch {
      toast.error('처리하지 못했습니다. 잠시 후 다시 시도해 주세요')
    } finally {
      setPendingId(null)
    }
  }

  const chips: {
    label: string
    n: number
    active: boolean
    attention?: boolean
    onClick: () => void
  }[] = [
    {
      label: '전체',
      n: summary.total,
      active: stage === 'all' && !priority,
      onClick: () => go({ stage: null, priority: null }),
    },
    {
      label: '승인 대기',
      attention: true,
      n: summary.approval,
      active: stage === 'approval',
      onClick: () => go({ stage: 'approval', priority: null }),
    },
    {
      label: '확인 필요',
      attention: true,
      n: summary.confirm,
      active: stage === 'confirm',
      onClick: () => go({ stage: 'confirm', priority: null }),
    },
    {
      label: '자동 수정 불가',
      attention: true,
      n: summary.unfixable ?? 0,
      active: stage === 'unfixable',
      onClick: () => go({ stage: 'unfixable', priority: null }),
    },
    {
      label: '제외 제안',
      n: summary.ignore,
      active: stage === 'ignore-suggested',
      onClick: () => go({ stage: 'ignore-suggested', priority: null }),
    },
    {
      label: 'P1',
      n: summary.p1,
      active: priority === 'P1',
      onClick: () => go({ stage: null, priority: 'P1' }),
    },
  ]

  const open = rows.find((r) => r.id === openId) ?? null
  const fix =
    open && (open.autofix.kind === 'ready' || open.autofix.kind === 'approve') ? open : null

  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs text-muted-foreground" suppressHydrationWarning>
        {lastActivity
          ? `러너 마지막 활동 ${relativeTime(lastActivity.at)} · ${lastActivity.shortId} · ${KIND_LABELS[lastActivity.kind]}`
          : '러너 활동 기록 없음'}
      </p>
      <div className="flex flex-wrap gap-2">
        {chips.map((c) => (
          <Button
            key={c.label}
            type="button"
            size="sm"
            variant={c.active ? 'default' : 'outline'}
            // 사람이 처리할 건이 있으면 주의 색으로 띄운다(선택된 칩은 기본 강조 유지)
            className={c.attention && c.n > 0 && !c.active ? ATTENTION_CHIP : undefined}
            aria-pressed={c.active}
            onClick={c.onClick}
          >
            {c.label} {c.n}
          </Button>
        ))}
      </div>
      <UrgentPanel
        rows={urgentList}
        truncated={urgentTruncated}
        busyId={pendingId}
        onAct={act}
        onClear={setClearTarget}
      />
      <AlertDialog open={!!clearTarget} onOpenChange={(o) => !o && setClearTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>긴급을 해제할까요?</AlertDialogTitle>
            <AlertDialogDescription>
              {clearTarget?.title} — 즉시 처리 대상에서 빠지고 정기 처리로 돌아갑니다
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (clearTarget) void act(clearTarget, 'urgent-clear')
                setClearTarget(null)
              }}
            >
              해제
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={service} onValueChange={(v) => go({ service: v })}>
          <TabsList>
            <TabsTrigger value="all">
              전체 {countLabel(counts.web + counts.worker, counts.web >= 25 || counts.worker >= 25)}
            </TabsTrigger>
            <TabsTrigger value="web">웹 {countLabel(counts.web, counts.web >= 25)}</TabsTrigger>
            <TabsTrigger value="worker">
              워커 {countLabel(counts.worker, counts.worker >= 25)}
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <Select value={stage} onValueChange={(v) => go({ stage: v })}>
          <SelectTrigger
            className="w-40 data-[size=default]:h-11 sm:data-[size=default]:h-9"
            aria-label="처리 단계"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">처리 단계: 전체</SelectItem>
            {(Object.keys(STAGE_LABELS) as Stage[]).map((k) => (
              <SelectItem key={k} value={k}>
                {STAGE_LABELS[k]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex gap-2 sm:hidden">
        <Select
          value={sort ?? 'default'}
          onValueChange={(v) => {
            if (v === 'default') setSort(null)
            else {
              setSort(v as SortKey)
              setDir(DESC_FIRST.includes(v as SortKey) ? 'desc' : 'asc')
            }
          }}
        >
          <SelectTrigger className="flex-1 data-[size=default]:h-11" aria-label="정렬 기준">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="default">기본 순서</SelectItem>
            <SelectItem value="priority">우선순위</SelectItem>
            <SelectItem value="title">오류</SelectItem>
            <SelectItem value="service">서비스</SelectItem>
            <SelectItem value="count">발생</SelectItem>
            <SelectItem value="userCount">사용자</SelectItem>
            <SelectItem value="lastSeen">마지막</SelectItem>
            <SelectItem value="stage">처리 단계</SelectItem>
          </SelectContent>
        </Select>
        <Select value={dir} onValueChange={(v) => setDir(v as SortDir)} disabled={!sort}>
          <SelectTrigger className="w-32 data-[size=default]:h-11" aria-label="정렬 방향">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="asc">오름차순</SelectItem>
            <SelectItem value="desc">내림차순</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <ul className="flex flex-col gap-2 sm:hidden">
        {rows.length === 0 ? (
          <li className="rounded-md border p-4 text-center text-sm text-muted-foreground">
            미해결 오류 없음
          </li>
        ) : (
          sorted.map((r) => (
            <li key={r.id}>
              <button
                type="button"
                onClick={() => setOpenId(r.id)}
                className="flex min-h-11 w-full flex-col gap-1.5 rounded-md border p-3 text-left text-sm"
              >
                <span className="flex items-center gap-2">
                  {r.urgent.active && <Badge variant="destructive">긴급</Badge>}
                  <PriorityBadge triage={r.triage} />
                  <StageBadge row={r} />
                </span>
                <FixPendingNote row={r} />
                <span className="font-medium break-words">{r.title}</span>
                <span className="text-xs text-muted-foreground" suppressHydrationWarning>
                  {r.service === 'web' ? '웹' : '워커'} · 발생 {r.count} · 사용자 {r.userCount} ·{' '}
                  {relativeTime(r.lastSeen)}
                </span>
              </button>
            </li>
          ))
        )}
      </ul>

      <div className="hidden sm:block">
        <Table>
          <TableHeader>
            <TableRow>
              <SortHead label="우선순위" k="priority" sort={sort} dir={dir} onSort={onSort} />
              <SortHead label="오류" k="title" sort={sort} dir={dir} onSort={onSort} />
              <SortHead label="서비스" k="service" sort={sort} dir={dir} onSort={onSort} />
              <SortHead
                label="발생"
                k="count"
                sort={sort}
                dir={dir}
                onSort={onSort}
                className="text-right"
              />
              <SortHead
                label="사용자"
                k="userCount"
                sort={sort}
                dir={dir}
                onSort={onSort}
                className="text-right"
              />
              <SortHead label="마지막" k="lastSeen" sort={sort} dir={dir} onSort={onSort} />
              <SortHead label="처리 단계" k="stage" sort={sort} dir={dir} onSort={onSort} />
              <TableHead>동작</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="py-8 text-center text-sm text-muted-foreground">
                  미해결 오류 없음
                </TableCell>
              </TableRow>
            ) : (
              sorted.map((r) => {
                return (
                  <TableRow key={r.id} className="cursor-pointer" onClick={() => setOpenId(r.id)}>
                    <TableCell>
                      <div className="flex flex-col items-start gap-1">
                        {r.urgent.active && <Badge variant="destructive">긴급</Badge>}
                        <PriorityBadge triage={r.triage} />
                      </div>
                    </TableCell>
                    <TableCell className="max-w-md">
                      <a
                        href={r.permalink}
                        target="_blank"
                        rel="noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="block truncate font-medium hover:underline"
                      >
                        {r.title}
                      </a>
                      {r.triage && (
                        <div className="truncate text-xs text-muted-foreground">
                          {triageReason(r.triage, r)}
                        </div>
                      )}
                      <div className="truncate text-xs text-muted-foreground">
                        {[r.culprit, r.shortId].filter(Boolean).join(' · ')}
                      </div>
                    </TableCell>
                    <TableCell>{r.service === 'web' ? '웹' : '워커'}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.count}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.userCount}</TableCell>
                    <TableCell className="whitespace-nowrap" suppressHydrationWarning>
                      {relativeTime(r.lastSeen)}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col items-start gap-1">
                        <StageBadge row={r} linked />
                        <FixPendingNote row={r} />
                      </div>
                    </TableCell>
                    <TableCell>
                      <ActionButtons row={r} busy={pendingId === r.id} onAct={act} />
                    </TableCell>
                  </TableRow>
                )
              })
            )}
          </TableBody>
        </Table>
      </div>

      <Sheet open={!!open} onOpenChange={(o) => !o && setOpenId(null)}>
        <SheetContent className="w-full overflow-y-auto sm:w-3/4 sm:max-w-md">
          {open && (
            <>
              <SheetHeader>
                <SheetTitle>{open.title}</SheetTitle>
                <SheetDescription>
                  {[open.shortId, open.culprit].filter(Boolean).join(' · ')}
                </SheetDescription>
              </SheetHeader>
              <div className="flex flex-col gap-5 px-4 pb-4 text-sm">
                <a
                  href={open.permalink}
                  target="_blank"
                  rel="noreferrer"
                  className="text-primary hover:underline"
                >
                  Sentry에서 보기 ↗
                </a>
                {open.stage === 'pr' && open.autofix.prUrl && (
                  <a
                    href={open.autofix.prUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-primary hover:underline"
                  >
                    PR #{open.autofix.prUrl.split('/').pop()} ↗
                  </a>
                )}
                <section className="flex flex-col gap-2">
                  <h3 className="font-semibold">AI 판단</h3>
                  {open.triage ? (
                    <dl className="grid grid-cols-[4rem_1fr] gap-y-1.5">
                      <dt className="text-muted-foreground">우선순위</dt>
                      <dd>
                        <PriorityBadge triage={open.triage} />
                      </dd>
                      <dt className="text-muted-foreground">유형</dt>
                      <dd>{CATEGORY_LABELS[open.triage.cat]}</dd>
                      <dt className="text-muted-foreground">근거</dt>
                      <dd>{triageReason(open.triage, open)}</dd>
                      <dt className="text-muted-foreground">제안</dt>
                      <dd>{ACT_LABELS[open.triage.act]}</dd>
                      <dt className="text-muted-foreground">판단 시각</dt>
                      <dd suppressHydrationWarning>{relativeTime(open.triage.at)}</dd>
                    </dl>
                  ) : (
                    <p className="text-muted-foreground">아직 판단 전</p>
                  )}
                </section>
                {fix && (
                  <section className="flex flex-col gap-2">
                    <h3 className="font-semibold">수정안</h3>
                    <dl className="grid grid-cols-[4rem_1fr] gap-y-1.5">
                      <dt className="text-muted-foreground">변경</dt>
                      <dd>
                        {fix.autofix.files}개 파일 · {fix.autofix.lines}줄
                      </dd>
                      <dt className="text-muted-foreground">검증</dt>
                      <dd>{fix.autofix.verify === 'ok' ? '통과' : '실패'}</dd>
                      <dt className="text-muted-foreground">AI 리뷰</dt>
                      <dd>{fix.autofix.review ?? '—'}</dd>
                      <dt className="text-muted-foreground">id</dt>
                      <dd className="font-mono text-xs break-all">{fix.autofix.id}</dd>
                    </dl>
                    {fix.preview ? (
                      <div className="flex flex-col gap-0.5">
                        <a
                          href={analysisIssueUrl(fix.preview.issue)}
                          target="_blank"
                          rel="noreferrer"
                          className="text-primary hover:underline"
                        >
                          수정안 보기 (비공개 이슈 #{fix.preview.issue}) ↗
                        </a>
                        <span className="font-mono text-xs text-muted-foreground">
                          patch sha {fix.preview.sha}
                        </span>
                      </div>
                    ) : (
                      fix.autofix.kind === 'ready' && (
                        <p className="text-xs text-amber-700 dark:text-amber-400">
                          수정안 내용이 게시되지 않았습니다. [수정 요청]으로 다시 생성하세요
                        </p>
                      )
                    )}
                    <p className="text-xs text-muted-foreground">코드는 PR에서 검토합니다</p>
                  </section>
                )}
                {open.stage === 'unfixable' && (
                  <section className="flex flex-col gap-2">
                    <h3 className="font-semibold">자동 수정 불가</h3>
                    <dl className="grid grid-cols-[4rem_1fr] gap-y-1.5">
                      <dt className="text-muted-foreground">사유</dt>
                      <dd>{UNFIXABLE_REASONS[open.autofix.reason!].text}</dd>
                      {open.autofix.loc && (
                        <>
                          <dt className="text-muted-foreground">위치</dt>
                          <dd className="font-mono text-xs break-all">{open.autofix.loc}</dd>
                        </>
                      )}
                      <dt className="text-muted-foreground">시각</dt>
                      <dd suppressHydrationWarning>
                        {open.autofix.at ? relativeTime(open.autofix.at) : '—'}
                      </dd>
                    </dl>
                    <p className="text-xs text-muted-foreground">
                      새 이벤트가 오면 다음 실행에서 다시 시도합니다
                    </p>
                  </section>
                )}
                {open.fixPending && (
                  <section className="flex flex-col gap-2">
                    <h3 className="font-semibold">수정 요청</h3>
                    <FixPendingNote row={open} />
                  </section>
                )}
                {open.stage === 'analyze-failed' && (
                  <section className="flex flex-col gap-2">
                    <h3 className="font-semibold">분석 실패</h3>
                    <dl className="grid grid-cols-[4rem_1fr] gap-y-1.5">
                      <dt className="text-muted-foreground">유형</dt>
                      <dd>{GROUP_LABELS[analyzeFailGroup(open.autofix.reason)]}</dd>
                      <dt className="text-muted-foreground">사유</dt>
                      <dd>
                        {analyzeFailText(open.autofix.reason)}
                        {open.autofix.reason && (
                          <span className="block font-mono text-xs text-muted-foreground">
                            {open.autofix.reason}
                          </span>
                        )}
                      </dd>
                    </dl>
                    {analyzeRetry(open.history, open.autofix.reason).hint && (
                      <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
                        {analyzeRetry(open.history, open.autofix.reason).hint} ·{' '}
                        <a
                          href={open.permalink}
                          target="_blank"
                          rel="noreferrer"
                          className="text-primary hover:underline"
                        >
                          Sentry 이슈 ↗
                        </a>
                      </p>
                    )}
                  </section>
                )}
                {open.history.length > 0 && (
                  <section className="flex flex-col gap-2">
                    <h3 className="font-semibold">처리 이력</h3>
                    <ol className="flex flex-col gap-1.5">
                      {open.history.map((h, i) => (
                        <li key={`${h.at}-${i}`} className="flex gap-2">
                          <span
                            className="w-24 shrink-0 text-xs text-muted-foreground tabular-nums"
                            suppressHydrationWarning
                          >
                            {historyTime(h.at)}
                          </span>
                          <span>
                            {KIND_LABELS[h.kind] ?? h.kind}
                            {(h.kind === 'analyze-failed'
                              ? analyzeFailText(h.reason)
                              : reasonText(h.reason)) && (
                              <span className="text-muted-foreground">
                                {' '}
                                ·{' '}
                                {h.kind === 'analyze-failed'
                                  ? analyzeFailText(h.reason)
                                  : reasonText(h.reason)}
                              </span>
                            )}
                          </span>
                        </li>
                      ))}
                    </ol>
                  </section>
                )}
                {open.autofix.kind === 'analyzed' && open.autofix.issueNumber && (
                  <section className="flex flex-col gap-2">
                    <h3 className="font-semibold">분석</h3>
                    <dl className="grid grid-cols-[4rem_1fr] gap-y-1.5">
                      <dt className="text-muted-foreground">판정</dt>
                      <dd>{VERDICT_LABELS[open.autofix.verdict ?? 'watch']}</dd>
                      <dt className="text-muted-foreground">확신도</dt>
                      <dd>{CONF_LABELS[open.autofix.conf ?? 'low']}</dd>
                      <dt className="text-muted-foreground">자동 수정</dt>
                      <dd>{open.autofix.auto === 'yes' ? '가능' : '불가'}</dd>
                      <dt className="text-muted-foreground">결과</dt>
                      <dd>
                        <a
                          href={analysisIssueUrl(open.autofix.issueNumber)}
                          target="_blank"
                          rel="noreferrer"
                          className="text-primary hover:underline"
                        >
                          이슈 #{open.autofix.issueNumber} ↗
                        </a>
                      </dd>
                      <dt className="text-muted-foreground">시각</dt>
                      <dd suppressHydrationWarning>
                        {open.autofix.at ? relativeTime(open.autofix.at) : '—'}
                      </dd>
                    </dl>
                  </section>
                )}
                <ActionButtons row={open} busy={pendingId === open.id} onAct={act} inSheet />
                {!open.urgent.active &&
                  (Date.now() - Date.parse(open.lastSeen) < URGENT_QUIET_MS ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-11 w-fit sm:h-8"
                      disabled={pendingId === open.id}
                      onClick={() => act(open, 'urgent')}
                    >
                      긴급 지정
                    </Button>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      24시간 안에 발생한 오류만 긴급 지정할 수 있습니다
                    </p>
                  ))}
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  )
}
