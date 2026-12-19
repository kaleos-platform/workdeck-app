import 'server-only'
import type { ErrorRow } from '@/components/admin/errors-table'
import { listComments, listIssues, listRecentIssues, type SentryIssue } from '@/lib/sentry/api'
import {
  deriveStage,
  parseAutofixState,
  parseFixRequest,
  parseHistory,
  parsePreview,
  parseTriage,
  parseUrgent,
  type AutofixState,
  type UrgentState,
} from './autofix-status'

const MAX_EXTRA_URGENT = 20
const PRIORITY_RANK = { P1: 1, P2: 2, P3: 3 } as const

// 어드민 오류 화면과 digest cron 이 공유하는 행 구성 — 활성 긴급 → 우선순위 → 사용자 → 발생 순 상위 25건.
// 상위 목록 밖이어도 최근 24시간 활성 긴급 이슈는 추가 행으로 포함(추가 조회 최대 20건)
export async function buildErrorRows(
  service: 'all' | 'web' | 'worker',
  limit = 25
): Promise<{
  rows: ErrorRow[]
  counts: { web: number; worker: number }
  urgentTruncated: boolean
}> {
  const [web, worker] = await Promise.all([listIssues('web'), listIssues('worker')])
  const counts = { web: web.length, worker: worker.length }
  const candidates = service === 'web' ? web : service === 'worker' ? worker : [...web, ...worker]
  const toRow = async (i: SentryIssue): Promise<ErrorRow> => {
    let autofix: AutofixState = { kind: 'none' }
    let triage: ReturnType<typeof parseTriage> = null
    let fix = { fixPending: false, fixRunnerAfter: false, fixUrgent: false } as ReturnType<
      typeof parseFixRequest
    >
    let history: ReturnType<typeof parseHistory> = []
    let preview: ReturnType<typeof parsePreview> = null
    let urgent: UrgentState = { active: false }
    if (i.numComments > 0) {
      try {
        const comments = await listComments(i.id)
        autofix = parseAutofixState(comments)
        triage = parseTriage(comments)
        fix = parseFixRequest(comments)
        history = parseHistory(comments)
        preview = parsePreview(
          comments,
          autofix.kind === 'ready' || autofix.kind === 'approve' ? autofix : {}
        )
        urgent = parseUrgent(comments, i.lastSeen)
      } catch {
        // 노트 한 건 조회 실패가 목록 전체를 막지 않게 한다
      }
    }
    return {
      ...i,
      autofix,
      triage,
      ...fix,
      history,
      ...(preview ? { preview } : {}),
      stage: deriveStage(autofix, triage),
      urgent,
    }
  }
  // 상위 25건 밖이어도 최근 24시간 긴급은 보이게 — 메모가 있는 이슈만 조회한다
  const svcs = service === 'all' ? (['web', 'worker'] as const) : ([service] as const)
  const recent = await Promise.all(
    svcs.map((s) =>
      // 조회 실패는 빈 목록이 아니라 '일부만 확인'으로 알린다
      listRecentIssues(s).catch(() => ({ issues: [] as SentryIssue[], truncated: true }))
    )
  )
  const known = new Set(candidates.map((i) => i.id))
  const extraAll = recent
    .flatMap((r) => r.issues)
    .filter((i) => !known.has(i.id) && i.numComments > 0)
    .sort((a, b) => Date.parse(b.lastSeen) - Date.parse(a.lastSeen))
  const extra = extraAll.slice(0, MAX_EXTRA_URGENT)
  // 기본 행을 먼저 조회한 뒤 추가 후보를 조회한다 (Sentry 429 로 기본 행이 깎이지 않게)
  const base = await Promise.all(candidates.map(toRow))
  const extraRows = await Promise.all(extra.map(toRow))
  const rank = (r: ErrorRow) =>
    r.stage === 'approval' ? 0 : r.triage ? PRIORITY_RANK[r.triage.p] : 4
  const sorted = [...base, ...extraRows.filter((r) => r.urgent.active)].sort(
    (a, b) =>
      Number(b.urgent.active) - Number(a.urgent.active) ||
      rank(a) - rank(b) ||
      b.userCount - a.userCount ||
      b.count - a.count
  )
  // 활성 긴급 행은 limit 으로 자르지 않는다 — limit 은 나머지 행에만 적용
  const urgentCount = sorted.filter((r) => r.urgent.active).length
  const rows = sorted.slice(0, Math.max(limit, urgentCount))
  return {
    rows,
    counts,
    urgentTruncated: recent.some((r) => r.truncated) || extraAll.length > extra.length,
  }
}
