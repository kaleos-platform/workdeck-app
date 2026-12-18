import 'server-only'
import type { ErrorRow } from '@/components/admin/errors-table'
import { listComments, listIssues } from '@/lib/sentry/api'
import {
  deriveStage,
  parseAutofixState,
  parseFixRequest,
  parseHistory,
  parsePreview,
  parseTriage,
  type AutofixState,
} from './autofix-status'

const PRIORITY_RANK = { P1: 1, P2: 2, P3: 3 } as const

// 어드민 오류 화면과 digest cron 이 공유하는 행 구성 — 우선순위 → 사용자 → 발생 순 상위 25건
export async function buildErrorRows(
  service: 'all' | 'web' | 'worker',
  limit = 25
): Promise<{ rows: ErrorRow[]; counts: { web: number; worker: number } }> {
  const [web, worker] = await Promise.all([listIssues('web'), listIssues('worker')])
  const counts = { web: web.length, worker: worker.length }
  const candidates = service === 'web' ? web : service === 'worker' ? worker : [...web, ...worker]
  const notes = await Promise.all(
    candidates.map(async (i) => {
      const none = {
        autofix: { kind: 'none' } as AutofixState,
        triage: null,
        fix: { fixPending: false, fixRunnerAfter: false },
        history: [],
        preview: null,
      }
      if (i.numComments <= 0) return none
      try {
        const comments = await listComments(i.id)
        const autofix = parseAutofixState(comments)
        const state = autofix.kind === 'ready' || autofix.kind === 'approve' ? autofix : {}
        return {
          autofix,
          triage: parseTriage(comments),
          fix: parseFixRequest(comments),
          history: parseHistory(comments),
          preview: parsePreview(comments, state),
        }
      } catch {
        // 노트 한 건 조회 실패가 목록 전체를 막지 않게 한다
        return none
      }
    })
  )
  const rank = (r: ErrorRow) =>
    r.stage === 'approval' ? 0 : r.triage ? PRIORITY_RANK[r.triage.p] : 4
  const rows = candidates
    .map((i, idx): ErrorRow => {
      const { autofix, triage, fix, history, preview } = notes[idx]
      return {
        ...i,
        autofix,
        triage,
        ...fix,
        history,
        ...(preview ? { preview } : {}),
        stage: deriveStage(autofix, triage),
      }
    })
    .sort((a, b) => rank(a) - rank(b) || b.userCount - a.userCount || b.count - a.count)
    .slice(0, limit)
  return { rows, counts }
}
