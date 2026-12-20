import 'server-only'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

// 환경변수 SENTRY_AUTOFIX_NOTE_SECRET(32자 이상): 앱과 맥미니 러너만 아는 ready/approve 노트 서명 키. 없으면 fail closed.
export type NoteKind =
  | 'ready'
  | 'approve'
  | 'analyze-request'
  | 'analyzed'
  | 'preview'
  | 'urgent'
  | 'urgent-clear'
  | 'urgent-request'
  | 'pr-open'
  | 'merged'
  | 'pr-closed'

const secret = () => {
  const s = process.env.SENTRY_AUTOFIX_NOTE_SECRET
  return s && s.length >= 32 ? s : null
}

export const isNoteSigConfigured = () => secret() !== null

function compute(key: string, kind: NoteKind, issueId: string, id: string, sha: string) {
  return createHmac('sha256', key)
    .update(`${kind}|${issueId}|${id}|${sha}`)
    .digest('hex')
    .slice(0, 32)
}

export function noteSig(kind: NoteKind, issueId: string, id: string, sha: string): string {
  const key = secret()
  if (!key) throw new Error('SENTRY_AUTOFIX_NOTE_SECRET 미설정')
  return compute(key, kind, issueId, id, sha)
}

export function verifyNoteSig(
  kind: NoteKind,
  issueId: string,
  id: string,
  sha: string,
  sig: string | undefined
): boolean {
  const key = secret()
  if (!key || !sig) return false
  const a = Buffer.from(sig)
  const b = Buffer.from(compute(key, kind, issueId, id, sha))
  return a.length === b.length && timingSafeEqual(a, b)
}

const ZERO16 = '0'.repeat(16)

// nonce = YYYYMMDD-HHMMSS-<8hex>(UTC 발급 시각)
const newNonce = (now: Date) =>
  `${now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}-${randomBytes(4).toString('hex')}`

// 긴급 지정·해제·분석 요청 메모(서명 포함) — 러너 lib.mjs 와 같은 형식
export const urgentNote = (issueId: string, by: 'runner' | 'admin', now = new Date()) => {
  const since = now.toISOString()
  return `autofix:urgent since=${since} by=${by} sig=${noteSig('urgent', issueId, since, ZERO16)}`
}
export const urgentClearNote = (issueId: string, by: 'runner' | 'admin', now = new Date()) => {
  const at = now.toISOString()
  return `autofix:urgent-clear at=${at} by=${by} sig=${noteSig('urgent-clear', issueId, at, ZERO16)}`
}
export const urgentRequestNote = (issueId: string, now = new Date()) => {
  const nonce = newNonce(now)
  return `autofix:request urgent id=${nonce} sig=${noteSig('urgent-request', issueId, nonce, ZERO16)}`
}

// 분석 요청 메모(서명 포함)
export function analyzeRequestNote(
  issueId: string,
  by: 'admin' | 'slack',
  now = new Date()
): string {
  const nonce = newNonce(now)
  return `autofix:analyze-request id=${nonce} by=${by} sig=${noteSig('analyze-request', issueId, nonce, '0'.repeat(16))}`
}
