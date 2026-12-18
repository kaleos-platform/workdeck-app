import 'server-only'
import { createHash } from 'node:crypto'
import { verifyNoteSig, type NoteKind } from './autofix-sig'

const BASE = 'https://sentry.io/api/0'
const org = () => process.env.SENTRY_ORG ?? 'kaleos'
const project = () => process.env.SENTRY_PROJECT ?? 'workdeck-app'

export type SentryIssue = {
  id: string
  shortId: string
  title: string
  culprit: string
  permalink: string
  count: number
  userCount: number
  firstSeen: string
  lastSeen: string
  numComments: number
  service: 'web' | 'worker'
}

export function isSentryApiConfigured(): boolean {
  return !!process.env.SENTRY_API_TOKEN
}

function assertIssueId(issueId: string) {
  if (!/^\d+$/.test(issueId)) throw new Error('잘못된 Sentry issueId')
}

async function sentryFetch(path: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${process.env.SENTRY_API_TOKEN}`,
      'Content-Type': 'application/json',
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) throw new Error(`Sentry API ${res.status}`)
  return res.json()
}

function toIssue(i: Record<string, unknown>, service: 'web' | 'worker'): SentryIssue {
  return {
    id: String(i.id),
    shortId: String(i.shortId),
    title: String(i.title),
    culprit: String(i.culprit ?? ''),
    permalink: String(i.permalink),
    count: Number(i.count),
    userCount: Number(i.userCount ?? 0),
    firstSeen: String(i.firstSeen),
    lastSeen: String(i.lastSeen),
    numComments: Number(i.numComments ?? 0),
    service,
  }
}

export async function listIssues(service: 'web' | 'worker'): Promise<SentryIssue[]> {
  const q = `is:unresolved environment:production lastSeen:-14d ${service === 'worker' ? '' : '!'}service:worker`
  const params = new URLSearchParams({ query: q, statsPeriod: '14d', sort: 'user', limit: '25' })
  const data = (await sentryFetch(`/projects/${org()}/${project()}/issues/?${params}`)) as Record<
    string,
    unknown
  >[]
  return data.map((i) => toIssue(i, service))
}

// 긴급 후보: 최근 24시간 내 발생한 미해결 이슈. 100건이 차면 일부만 본 것(truncated)
export async function listRecentIssues(
  service: 'web' | 'worker'
): Promise<{ issues: SentryIssue[]; truncated: boolean }> {
  const q = `is:unresolved environment:production lastSeen:-24h ${service === 'worker' ? '' : '!'}service:worker`
  const params = new URLSearchParams({
    query: q,
    statsPeriod: '24h',
    sort: 'user',
    limit: '100',
  })
  const data = (await sentryFetch(`/projects/${org()}/${project()}/issues/?${params}`)) as Record<
    string,
    unknown
  >[]
  return { issues: data.map((i) => toIssue(i, service)), truncated: data.length >= 100 }
}

// ready · approve · analyze-request · analyzed · preview 노트는 서명이 맞는 것만 인정한다 (Sentry 접근권만으로 위조 불가)
function isAuthentic(issueId: string, text: string): boolean {
  const first = text.trim().split('\n')[0]
  const base =
    /^autofix:(ready|approve|analyze-request|analyzed|preview|urgent-clear|urgent)(\s|$)/.exec(
      first
    )?.[1] as NoteKind | undefined
  // 서명 없는 일반 request 는 통과, `request urgent id=` 만 긴급 요청으로 서명 검증
  const kind =
    base ?? (/^autofix:request urgent id=/.test(first) ? ('urgent-request' as const) : undefined)
  if (!kind) return true
  const f = Object.fromEntries([...first.matchAll(/(\w+)=(\S+)/g)].map((m) => [m[1], m[2]]))
  const sha =
    kind === 'analyze-request' ||
    kind === 'urgent-request' ||
    kind === 'urgent' ||
    kind === 'urgent-clear'
      ? '0'.repeat(16)
      : kind === 'analyzed'
        ? createHash('sha256')
            .update(`${f.verdict}|${f.conf}|${f.auto}|${f.issue}`)
            .digest('hex')
            .slice(0, 16)
        : kind === 'preview'
          ? `${f.sha}:${f.issue}`
          : (f.sha ?? '')
  const id = kind === 'urgent' ? f.since : kind === 'urgent-clear' ? f.at : f.id
  return verifyNoteSig(kind, issueId, id ?? '', sha, f.sig)
}

// 긴급 활성 판정(마지막 발생 24h 이내)용 — 이슈 한 건의 lastSeen
export async function getIssueLastSeen(issueId: string): Promise<string> {
  assertIssueId(issueId)
  const d = (await sentryFetch(`/organizations/${org()}/issues/${issueId}/`)) as {
    lastSeen?: string
  }
  if (!d.lastSeen) throw new Error('Sentry lastSeen 없음')
  return d.lastSeen
}

export async function listComments(
  issueId: string
): Promise<{ text: string; dateCreated: string }[]> {
  assertIssueId(issueId)
  const data = (await sentryFetch(`/organizations/${org()}/issues/${issueId}/comments/`)) as {
    data?: { text?: string }
    dateCreated: string
  }[]
  return data
    .map((c) => ({ text: c.data?.text ?? '', dateCreated: c.dateCreated }))
    .filter((c) => isAuthentic(issueId, c.text))
}

export async function addComment(issueId: string, text: string): Promise<void> {
  assertIssueId(issueId)
  await sentryFetch(`/organizations/${org()}/issues/${issueId}/comments/`, {
    method: 'POST',
    body: JSON.stringify({ text }),
  })
}
