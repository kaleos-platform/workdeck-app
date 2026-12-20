import 'server-only'
import { unstable_cache } from 'next/cache'
import { getResolvedTimes, listComments, listIssues30d, type StatusIssue } from './api'
import { buildStatus, urgentEpisodes, type StatusView } from './status-metrics'

const COMMENT_BUDGET = 60
const COMMENT_CONCURRENCY = 6
const DETAIL_BUDGET = 30
const DETAIL_CONCURRENCY = 4
const MAX_CONSECUTIVE_FAILS = 3

export type ErrorStatus = StatusView & { partial: boolean; missed: number; generatedAt: string }

// 예산(limit)·동시 실행·중단 규칙: 429 또는 연속 실패 3회면 남은 항목을 시작하지 않는다(결과 undefined).
async function runLimited<T, R>(
  items: T[],
  budget: number,
  concurrency: number,
  fn: (item: T) => Promise<R>
): Promise<{ results: (R | undefined)[]; missed: number }> {
  const todo = items.slice(0, budget)
  const results: (R | undefined)[] = new Array(todo.length).fill(undefined)
  let next = 0
  let streak = 0
  let stopped = false
  let ok = 0
  const worker = async () => {
    while (!stopped && next < todo.length) {
      const i = next++
      try {
        results[i] = await fn(todo[i])
        streak = 0
        ok++
      } catch (e) {
        if ((e as { status?: number }).status === 429 || ++streak >= MAX_CONSECUTIVE_FAILS)
          stopped = true
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker))
  return { results, missed: items.length - ok }
}

const byLastSeenDesc = (a: StatusIssue, b: StatusIssue) =>
  Date.parse(b.lastSeen) - Date.parse(a.lastSeen)

async function load(): Promise<ErrorStatus> {
  const now = Date.now()
  const [web, worker] = await Promise.all([listIssues30d('web'), listIssues30d('worker')])
  const issues = [...web.issues, ...worker.issues].sort(byLastSeenDesc)
  let missed = 0

  const withNotes = issues.filter((i) => i.numComments > 0)
  const c = await runLimited(withNotes, COMMENT_BUDGET, COMMENT_CONCURRENCY, (i) =>
    listComments(i.id)
  )
  missed += c.missed
  const comments = new Map<string, { text: string; dateCreated: string }[]>()
  withNotes.forEach((i, k) => {
    const r = c.results[k]
    if (r) comments.set(i.id, r)
  })

  const since30 = now - 30 * 86_400_000
  const hasUrgent = (i: StatusIssue) =>
    urgentEpisodes(comments.get(i.id) ?? [], [], now).some((e) => Date.parse(e.since) >= since30)
  const detail = [
    ...issues.filter(hasUrgent),
    ...issues.filter(
      (i) => i.status === 'unresolved' && i.substatus === 'regressed' && !hasUrgent(i)
    ),
    ...issues.filter((i) => i.status === 'resolved' && !hasUrgent(i)),
  ]
  const d = await runLimited(detail, DETAIL_BUDGET, DETAIL_CONCURRENCY, (i) =>
    getResolvedTimes(i.id)
  )
  missed += d.missed
  const resolved = new Map<string, string[] | null>()
  detail.forEach((i, k) => {
    const r = d.results[k]
    if (r) resolved.set(i.id, r)
  })

  return {
    ...buildStatus({ issues, comments, resolved, now }),
    partial: web.truncated || worker.truncated || missed > 0,
    missed,
    generatedAt: new Date(now).toISOString(),
  }
}

// 5분 캐시. 목록 조회 실패는 throw → 캐시되지 않음
export const loadErrorStatus = unstable_cache(load, ['sentry-status-30d'], { revalidate: 300 })
