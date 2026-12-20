import type { StatusIssue } from './api'
import { URGENT_CLEAR_NOTE, URGENT_NOTE } from './autofix-status'

// 입력 메모는 listComments 가 서명 검증한 것. 순수 함수만(crypto·fetch 없음).
type Comment = { text: string; dateCreated: string }
const DAY = 86_400_000
const PR_STATE_NOTE = /^autofix:(pr-open|merged|pr-closed) pr=(\d{1,7}) sig=[0-9a-f]{32}$/
const STATE = { 'pr-open': 'open', merged: 'merged', 'pr-closed': 'closed' } as const
const line = (c: Comment) => c.text.trim().split('\n')[0]
const ms = (s: string) => Date.parse(s)

export type PrState = 'open' | 'merged' | 'closed'
export type PrFact = { pr: number; state: PrState; at: string }

export function parsePrFacts(comments: Comment[]): { verified: PrFact[]; unverified: boolean } {
  const byPr = new Map<number, PrFact>()
  let legacy = false
  for (const c of comments) {
    const l = line(c)
    const m = PR_STATE_NOTE.exec(l)
    if (!m) {
      if (/^autofix:pr(\s|$)/.test(l)) legacy = true
      continue
    }
    const next: PrFact = {
      pr: Number(m[2]),
      state: STATE[m[1] as keyof typeof STATE],
      at: c.dateCreated,
    }
    const cur = byPr.get(next.pr)
    const rank = (s: PrState) => (s === 'open' ? 0 : 1)
    if (
      !cur ||
      rank(next.state) > rank(cur.state) ||
      (rank(next.state) === rank(cur.state) && ms(next.at) >= ms(cur.at))
    )
      byPr.set(next.pr, next)
  }
  const verified = [...byPr.values()]
  return { verified, unverified: legacy && verified.length === 0 }
}

export type Episode = {
  since: string
  end?: string
  outcome: 'resolved' | 'faded' | 'ongoing' | 'unknown'
  ms?: number
}

export function urgentEpisodes(
  comments: Comment[],
  resolvedTimes: string[] | null,
  now: number
): Episode[] {
  const ev: { t: number; at: string; kind: 'urgent' | 'clear'; by: string }[] = []
  for (const c of comments) {
    const l = line(c)
    const u = URGENT_NOTE.exec(l)
    const k = URGENT_CLEAR_NOTE.exec(l)
    const m = u ?? k
    if (m && Number.isFinite(ms(m[1])))
      ev.push({ t: ms(m[1]), at: m[1], kind: u ? 'urgent' : 'clear', by: m[2] })
  }
  ev.sort((a, b) => a.t - b.t)
  const spans: { since: string; end?: string; by?: string }[] = []
  let open: { since: string } | null = null
  for (const e of ev) {
    if (e.kind === 'urgent') open ??= { since: e.at }
    else if (open) {
      spans.push({ since: open.since, end: e.at, by: e.by })
      open = null
    }
  }
  if (open) spans.push({ since: open.since })
  return spans.map((s) => {
    const from = ms(s.since)
    const to = s.end ? ms(s.end) : now
    const res = (resolvedTimes ?? []).map(ms).find((t) => t >= from && t <= to)
    const admin = s.by === 'admin' ? to : undefined
    const hit = [res, admin].filter((t): t is number => t !== undefined)
    const ep: Episode = { since: s.since, ...(s.end ? { end: s.end } : {}), outcome: 'ongoing' }
    if (hit.length) return { ...ep, outcome: 'resolved', ms: Math.min(...hit) - from }
    if (resolvedTimes === null) return { ...ep, outcome: 'unknown' }
    return { ...ep, outcome: s.end ? 'faded' : 'ongoing' }
  })
}

export type DoneRow = {
  id: string
  shortId: string
  title: string
  permalink: string
  service: 'web' | 'worker'
  status: StatusIssue['status']
  relapsed: boolean
  prs: PrFact[]
  prUnverified: boolean
  analysisOnly: boolean
  durationMs?: number
  lastAt: string
}

export type StatusView = {
  counts: {
    firstSeen30d: number
    resolvedNow: number
    resolvedIn30d: { n: number; complete: boolean }
    ignoredNow: number
    prs: { open: number; merged: number; closed: number; unverified: number }
  }
  urgent: {
    episodes: number
    resolved: number
    faded: number
    ongoing: number
    unknown: number
    medianMs?: number
    rows: (Episode & { issue: StatusIssue })[]
  }
  done: DoneRow[]
}

export function buildStatus(input: {
  issues: StatusIssue[]
  comments: Map<string, Comment[]>
  resolved: Map<string, string[] | null>
  now: number
}): StatusView {
  const { issues, comments, resolved, now } = input
  const since30 = now - 30 * DAY
  const counts: StatusView['counts'] = {
    firstSeen30d: 0,
    resolvedNow: 0,
    resolvedIn30d: { n: 0, complete: true },
    ignoredNow: 0,
    prs: { open: 0, merged: 0, closed: 0, unverified: 0 },
  }
  const urgent: StatusView['urgent'] = {
    episodes: 0,
    resolved: 0,
    faded: 0,
    ongoing: 0,
    unknown: 0,
    rows: [],
  }
  const times: number[] = []
  const done: DoneRow[] = []

  for (const i of issues) {
    const cs = comments.get(i.id) ?? []
    const rt = resolved.get(i.id) ?? null
    if (ms(i.firstSeen) >= since30) counts.firstSeen30d++
    const eps = urgentEpisodes(cs, rt, now).filter((e) => ms(e.since) >= since30)
    const regressed = i.substatus === 'regressed'
    if (i.status === 'resolved') counts.resolvedNow++
    // 상세 조회 대상(해결됨·재발·긴급 에피소드)인데 못 가져왔으면 30일 해결 수는 불완전
    if ((i.status === 'resolved' || regressed || eps.length) && rt === null)
      counts.resolvedIn30d.complete = false
    if (i.status === 'ignored') counts.ignoredNow++
    if (rt?.some((t) => ms(t) >= since30)) counts.resolvedIn30d.n++

    for (const e of eps) {
      urgent.episodes++
      urgent[e.outcome]++
      if (e.outcome === 'resolved' && e.ms !== undefined) times.push(e.ms)
      urgent.rows.push({ ...e, issue: i })
    }

    const { verified, unverified } = parsePrFacts(cs)
    for (const p of verified) counts.prs[p.state]++
    if (unverified) counts.prs.unverified++

    const autofixLines = cs.filter((c) => /^autofix:/.test(line(c)))
    const analysis = cs.some((c) => /^autofix:(analysis|analyzed)(\s|$)/.test(line(c)))
    const relapsed = i.status === 'unresolved' && (!!rt?.length || regressed)
    if (i.status === 'unresolved' && !relapsed && !verified.length && !unverified && !analysis)
      continue
    const lastResolved = rt?.length ? rt[rt.length - 1] : undefined
    const startEp = eps.length ? eps[eps.length - 1].since : i.firstSeen
    const stamps = [lastResolved, ...autofixLines.map((c) => c.dateCreated)].filter(
      (s): s is string => !!s
    )
    done.push({
      id: i.id,
      shortId: i.shortId,
      title: i.title,
      permalink: i.permalink,
      service: i.service,
      status: i.status,
      relapsed,
      prs: verified,
      prUnverified: unverified,
      analysisOnly: analysis && !verified.length && !unverified,
      ...(i.status === 'resolved' && lastResolved
        ? { durationMs: Math.max(0, ms(lastResolved) - ms(startEp)) }
        : {}),
      lastAt: stamps.sort((a, b) => ms(b) - ms(a))[0] ?? i.lastSeen,
    })
  }
  times.sort((a, b) => a - b)
  if (times.length) {
    const h = times.length >> 1
    urgent.medianMs = times.length % 2 ? times[h] : (times[h - 1] + times[h]) / 2
  }
  done.sort((a, b) => ms(b.lastAt) - ms(a.lastAt))
  return { counts, urgent, done }
}
