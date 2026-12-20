// Sentry 이슈 노트(`autofix:` 접두)로 자동 수정 상태를 표현한다. Phase 3 러너도 같은 형식으로 쓴다.
export type AutofixKind =
  | 'none'
  | 'request'
  | 'running'
  | 'pr'
  | 'analysis'
  | 'failed'
  | 'skip'
  | 'ready'
  | 'approve'
  | 'analyze-request'
  | 'analyzing'
  | 'analyzed'
  | 'analyze-failed'

export type AutofixState = {
  kind: AutofixKind
  at?: string
  prUrl?: string
  until?: string
  reason?: string
  // failed 의 위치 힌트(path:line) — 정보 부족 사유에서 라벨 위치가 1곳일 때만
  loc?: string
  // ready · approve 메모
  id?: string
  sha?: string
  files?: number
  lines?: number
  verify?: 'ok' | 'fail'
  review?: 'approve' | 'blocking'
  by?: 'admin' | 'slack'
  // analyze-request · analyzing · analyzed 메모. id 는 nonce
  verdict?: 'fix' | 'watch' | 'ignore'
  conf?: 'high' | 'mid' | 'low'
  auto?: 'yes' | 'no'
  issueNumber?: number
  // 서명(sig=)은 서버(api.ts listComments)에서만 검증한다 — 이 파일은 클라이언트에서도 쓰이므로 crypto 없음
}

const PR_URL = /^https:\/\/github\.com\/kaleos-platform\/[\w.-]+\/pull\/\d+$/
const KNOWN =
  /^autofix:(request|running|pr|analysis|failed|skip|ready|approve|analyze-request|analyzing|analyzed|analyze-failed)(\s|$)/

const NONCE = '(\\d{8}-\\d{6}-[0-9a-f]{8})'
const ANALYZE_REQUEST = new RegExp(
  `^autofix:analyze-request id=${NONCE} by=(admin|slack|runner) sig=([0-9a-f]{32})$`
)
const ANALYZING = new RegExp(`^autofix:analyzing id=${NONCE} until=(\\S+)$`)
const ANALYZED = new RegExp(
  `^autofix:analyzed id=${NONCE} verdict=(fix|watch|ignore) conf=(high|mid|low) auto=(yes|no) issue=(\\d{1,7}) sig=([0-9a-f]{32})$`
)
const ANALYZE_FAILED = /^autofix:analyze-failed ([a-z0-9-]{1,40})$/

export const analysisIssueUrl = (n: number) =>
  `https://github.com/kaleos-platform/kaleos-ax-project/issues/${n}`

const PENDING_ID = /^\d{8}-\d{6}-[0-9a-f]{4}-[A-Za-z0-9-]{3,40}$/
const SHA = /^[0-9a-f]{16}$/

type Comment = { text: string; dateCreated: string }

// 첫 줄의 key=value 쌍
function kv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of text
    .trim()
    .split('\n')[0]
    .matchAll(/(\w+)=(\S+)/g))
    out[m[1]] = m[2]
  return out
}

// ready · approve 는 id·sha 가 올바를 때만 유효 — 아니면 없는 노트로 본다
function isValid(text: string): boolean {
  const t = text.trim()
  if (!KNOWN.test(t)) return false
  const first = t.split('\n')[0]
  if (/^autofix:analyze-request(\s|$)/.test(t)) return ANALYZE_REQUEST.test(first)
  if (/^autofix:analyzing(\s|$)/.test(t)) return ANALYZING.test(first)
  if (/^autofix:analyzed(\s|$)/.test(t)) return ANALYZED.test(first)
  if (/^autofix:analyze-failed(\s|$)/.test(t)) return ANALYZE_FAILED.test(first)
  if (!/^autofix:(ready|approve)(\s|$)/.test(t)) return true
  const { id, sha } = kv(t)
  return PENDING_ID.test(id ?? '') && SHA.test(sha ?? '')
}

export function parseAutofixState(comments: Comment[]): AutofixState {
  const valid = comments
    .filter((c) => isValid(c.text))
    .sort((a, b) => Date.parse(b.dateCreated) - Date.parse(a.dateCreated))
  // analyzed 는 그보다 앞선 최신 analyze-request 의 nonce 와 같을 때만 인정 (과거 판정 재게시 차단)
  const latest = valid.find((c) => {
    const f = ANALYZED.exec(c.text.trim().split('\n')[0])
    if (!f) return true
    const req = valid.find(
      (r) =>
        Date.parse(r.dateCreated) < Date.parse(c.dateCreated) &&
        ANALYZE_REQUEST.test(r.text.trim().split('\n')[0])
    )
    return !!req && ANALYZE_REQUEST.exec(req.text.trim().split('\n')[0])![1] === f[1]
  })
  if (!latest) return { kind: 'none' }

  const [head, ...rest] = latest.text.trim().split('\n')[0].slice('autofix:'.length).split(/\s+/)
  const arg = rest.join(' ')
  const at = latest.dateCreated
  switch (head) {
    case 'request':
    case 'analysis':
    case 'skip':
      return { kind: head, at }
    case 'running': {
      const until = arg.match(/until=(\S+)/)?.[1]
      return { kind: 'running', at, until }
    }
    case 'pr':
      return { kind: 'pr', at, prUrl: PR_URL.test(rest[0] ?? '') ? rest[0] : undefined }
    case 'ready': {
      const f = kv(latest.text)
      return {
        kind: 'ready',
        at,
        id: f.id,
        sha: f.sha,
        files: Number(f.files) || 0,
        lines: Number(f.lines) || 0,
        verify: f.verify === 'ok' ? 'ok' : 'fail',
        review: f.review === 'approve' ? 'approve' : 'blocking',
      }
    }
    case 'approve': {
      const f = kv(latest.text)
      return { kind: 'approve', at, id: f.id, sha: f.sha, by: f.by === 'slack' ? 'slack' : 'admin' }
    }
    case 'analyze-request': {
      const f = kv(latest.text)
      return { kind: head, at, id: f.id, by: f.by === 'slack' ? 'slack' : 'admin' }
    }
    case 'analyzing': {
      const f = kv(latest.text)
      return { kind: head, at, id: f.id, until: f.until }
    }
    case 'analyzed': {
      const f = ANALYZED.exec(latest.text.trim().split('\n')[0])!
      return {
        kind: head,
        at,
        id: f[1],
        verdict: f[2] as AutofixState['verdict'],
        conf: f[3] as AutofixState['conf'],
        auto: f[4] as AutofixState['auto'],
        issueNumber: Number(f[5]),
      }
    }
    case 'analyze-failed':
      return { kind: head, at, reason: rest[0] }
    case 'failed': {
      const loc = arg.match(/(?:^|\s)loc=(\S+)/)?.[1]
      return { kind: 'failed', at, reason: rest[0] || undefined, ...(isLoc(loc) ? { loc } : {}) }
    }
    default:
      return { kind: 'none' }
  }
}

// 분석 요청은 이미 요청됨·분석 중(만료 전)이면 생략
export function shouldWriteNote(
  current: AutofixState,
  next: 'request' | 'skip' | 'analyze-request',
  now: number = Date.now()
): boolean {
  if (next === 'analyze-request' && current.kind === 'analyzing') return isUntilPassed(current, now)
  // 수정안 승인 흐름(ready·approve·진행 중 running)을 분석 요청으로 덮지 않는다
  if (next === 'analyze-request' && (current.kind === 'ready' || current.kind === 'approve'))
    return false
  if (next === 'analyze-request' && current.kind === 'running') return isUntilPassed(current, now)
  return current.kind !== next
}

export const isUntilPassed = (s: AutofixState, now: number = Date.now()) =>
  !!s.until && Date.parse(s.until) < now

// 검증 통과·리뷰 승인된 ready 만 승인 가능
export const isApprovable = (s: AutofixState) =>
  s.kind === 'ready' && s.verify === 'ok' && s.review === 'approve'

// 승인은 최신 ready 의 id·sha 와 정확히 일치하고 검증·리뷰가 통과일 때만
export function canApprove(state: AutofixState, id: string, sha: string): boolean {
  return isApprovable(state) && state.id === id && state.sha === sha
}

export type Triage = {
  p: 'P1' | 'P2' | 'P3'
  cat: 'user-block' | 'data-loss' | 'integration' | 'degraded' | 'noise'
  act: 'fix' | 'confirm' | 'ignore'
  at: string
}

const TRIAGE =
  /^autofix:triage p=(P[123]) cat=(user-block|data-loss|integration|degraded|noise) act=(fix|confirm|ignore)$/

export function parseTriage(comments: Comment[]): Triage | null {
  let best: Triage | null = null
  for (const c of comments) {
    const m = c.text.trim().split('\n')[0].trim().match(TRIAGE)
    if (!m) continue
    if (best && Date.parse(c.dateCreated) <= Date.parse(best.at)) continue
    best = {
      p: m[1] as Triage['p'],
      cat: m[2] as Triage['cat'],
      act: m[3] as Triage['act'],
      at: c.dateCreated,
    }
  }
  return best
}

// 정보 부족으로 자동 수정을 못 한 사유 — 러너 lib.mjs 의 UNFIXABLE 과 같은 목록. 문구는 고정(AI 문장 아님)
export const UNFIXABLE_REASONS: Record<string, { short: string; text: string }> = {
  'insufficient-message-only': {
    short: '스택 없음',
    text: '스택 없음 — 호출부가 err 객체를 넘겨야 함',
  },
  'insufficient-library-only': {
    short: '라이브러리 스택만',
    text: '라이브러리 내부 스택만 있음 — 앱 코드에서 감싸 다시 던지거나 호출부를 남겨야 함',
  },
  'insufficient-runtime-frames': {
    short: '앱 위치 불명',
    text: '앱 프레임이 런타임·빌드 파일뿐 — 원본 위치를 알 수 없음',
  },
  'insufficient-minified-no-sourcemap': {
    short: '소스맵 없음',
    text: '소스맵 없는 압축 코드 — 소스맵 업로드 확인 필요',
  },
  'insufficient-no-locator': {
    short: '로그 위치 없음',
    text: '로그 라벨 위치를 찾지 못함 — 호출부가 err 객체를 넘겨야 함',
  },
  'insufficient-ambiguous-label': {
    short: '로그 위치 여러 곳',
    text: '같은 로그 라벨이 여러 곳에 있음 — 라벨을 구분하거나 err 객체를 넘겨야 함',
  },
  'blocked-label-path': {
    short: '수정 금지 경로',
    text: '로그 위치가 자동 수정 금지 경로(워커 등) — 사람이 직접 수정',
  },
}

// 분석 실패 사유 — 수정 불가 사유와 같은 문구를 쓰고, 분석 전용 코드를 더한다
export const ANALYZE_FAIL_REASONS: Record<string, string> = {
  'insufficient-no-context': '제목·경로 정보가 없어 분석할 근거가 없음',
}

// 수정 흐름 실패 사유 중 문구가 필요한 것
const FIX_FAIL_REASONS: Record<string, string> = {
  'preview-failed': '수정안을 비공개 이슈에 올리지 못했습니다. [수정 요청]으로 다시 시도하세요',
}

export const reasonText = (reason: string | undefined): string | undefined =>
  reason
    ? (ANALYZE_FAIL_REASONS[reason] ?? UNFIXABLE_REASONS[reason]?.text ?? FIX_FAIL_REASONS[reason])
    : undefined

export type AnalyzeFailGroup = 'insufficient' | 'safety' | 'transient'

// 안전 검사 차단만. gitleaks-error(도구 실행 실패)·analysis-missing·analysis-invalid-utf8(출력 형식)은 일시 오류다
const SAFETY_CODE =
  /^(source-fragment|token-leak|pii|analysis)-|^(gitleaks-found|verdict-invalid|env-file-in-export)$/
const TRANSIENT_CODE = /^(gitleaks-error|analysis-missing-or-unsafe|analysis-invalid-utf8)$/

export function analyzeFailGroup(code: string | undefined): AnalyzeFailGroup {
  if (code?.startsWith('insufficient-')) return 'insufficient'
  return code && SAFETY_CODE.test(code) && !TRANSIENT_CODE.test(code) ? 'safety' : 'transient'
}

const ANALYZE_GROUP_TEXT: Record<AnalyzeFailGroup, string> = {
  insufficient:
    '오류에 코드 위치·경로·제목 정보가 거의 없어 분석할 근거가 없습니다. 다시 요청해도 결과가 같습니다.',
  safety:
    '분석 결과에 오류 원문이나 민감해 보이는 값이 들어 있어 게시하지 않았습니다. AI 결과는 매번 달라서 다시 요청하면 통과할 수 있습니다.',
  transient: '분석 실행 중 일시적인 오류가 났습니다. 다시 요청하면 됩니다.',
}

export const GROUP_LABELS: Record<AnalyzeFailGroup, string> = {
  insufficient: '정보 부족',
  safety: '안전 검사 차단',
  transient: '일시 오류',
}

// 분석 실패 사유 문구 — 고정 문구가 있으면 그것, 없으면 그룹 문구
export const analyzeFailText = (code: string | undefined): string =>
  (code && ANALYZE_FAIL_REASONS[code]) ?? ANALYZE_GROUP_TEXT[analyzeFailGroup(code)]

// 마지막 분석 성공(analyzed) 이후 끝에서부터 안전 검사 차단이 이어진 횟수 — 수정 흐름·요청·진행 메모는 건너뛴다
function trailingSafetyFailures(history: HistoryEntry[]): number {
  let n = 0
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i]
    if (h.kind === 'analyzed') break
    if (h.kind !== 'analyze-failed') continue
    if (analyzeFailGroup(h.reason) !== 'safety') break
    n++
  }
  return n
}

// 분석 실패 후 [다시 요청]을 보일지와, 숨길 때의 안내 문구
export function analyzeRetry(
  history: HistoryEntry[],
  reason: string | undefined
): { retry: boolean; hint?: string } {
  const group = analyzeFailGroup(reason)
  if (group === 'insufficient')
    return { retry: false, hint: '다시 요청해도 결과가 같습니다 — 직접 확인 필요' }
  if (group === 'safety' && trailingSafetyFailures(history) >= 2)
    return { retry: false, hint: '반복 실패 — 직접 확인 필요' }
  return { retry: true }
}

const isLoc = (s: string | undefined): s is string =>
  !!s && /^[A-Za-z0-9_][\w./-]{0,150}:\d{1,6}$/.test(s) && !s.includes('..')

export const isUnfixable = (s: AutofixState) =>
  s.kind === 'failed' && !!s.reason && Object.hasOwn(UNFIXABLE_REASONS, s.reason)

export type Stage =
  | 'unjudged'
  | 'fix-planned'
  | 'confirm'
  | 'ignore-suggested'
  | 'approval'
  | 'approved'
  | 'requested'
  | 'running'
  | 'pr'
  | 'analysis'
  | 'analyze-requested'
  | 'analyzing'
  | 'analyzed'
  | 'analyze-failed'
  | 'failed'
  | 'unfixable'
  | 'skipped'

export const STAGE_LABELS: Record<Stage, string> = {
  unjudged: '판단 전',
  'fix-planned': '수정 예정',
  confirm: '확인 필요',
  'ignore-suggested': '제외 제안',
  approval: '승인 대기',
  approved: '승인됨',
  requested: '요청됨',
  running: '진행 중',
  pr: 'PR',
  analysis: '분석만',
  'analyze-requested': '분석 요청됨',
  analyzing: '분석 중',
  analyzed: '분석 완료',
  'analyze-failed': '분석 실패',
  failed: '실패',
  unfixable: '자동 수정 불가',
  skipped: '제외',
}

const BY_KIND: Partial<Record<AutofixKind, Stage>> = {
  ready: 'approval',
  approve: 'approved',
  request: 'requested',
  running: 'running',
  pr: 'pr',
  analysis: 'analysis',
  'analyze-request': 'analyze-requested',
  analyzing: 'analyzing',
  analyzed: 'analyzed',
  'analyze-failed': 'analyze-failed',
  failed: 'failed',
  skip: 'skipped',
}
const BY_ACT: Record<Triage['act'], Stage> = {
  fix: 'fix-planned',
  confirm: 'confirm',
  ignore: 'ignore-suggested',
}

export function deriveStage(state: AutofixState, triage: Triage | null): Stage {
  if (isUnfixable(state)) return 'unfixable'
  return BY_KIND[state.kind] ?? (triage ? BY_ACT[triage.act] : 'unjudged')
}

export const CATEGORY_LABELS: Record<Triage['cat'], string> = {
  'user-block': '사용자 차단',
  'data-loss': '데이터 누락',
  integration: '외부 연동',
  degraded: '기능 저하',
  noise: '노이즈',
}

// AI 자유 문장은 쓰지 않고 코드와 수치로만 근거를 만든다
export function triageReason(
  triage: Triage,
  row: { count: number; userCount: number; firstSeen: string },
  now: number = Date.now()
): string {
  const days = Math.max(1, Math.ceil((now - Date.parse(row.firstSeen)) / 86_400_000) || 1)
  const parts = [CATEGORY_LABELS[triage.cat], `${days}일간 ${row.count}회`]
  if (row.userCount > 0) parts.push(`사용자 ${row.userCount}명`)
  return parts.join(' · ')
}

// 정기 처리(run.mjs) 시작 시각(KST) — scripts/sentry-autofix/ai.workdeck.sentry-autofix.plist 와 맞춘다
export const AUTOFIX_RUN_KST = '04:30'
const DAY_MS = 86_400_000

// 다음 정기 처리까지 남은 시간(ms). KST 는 UTC+9(서머타임 없음)
export function msUntilNextRun(now: number = Date.now()): number {
  const [h, m] = AUTOFIX_RUN_KST.split(':').map(Number)
  const kst = now + 9 * 3_600_000
  const next = kst - (kst % DAY_MS) + (h * 60 + m) * 60_000
  return next > kst ? next - kst : next + DAY_MS - kst
}

// 수정 요청 판단은 분석 요청 흐름(analyze-*) 메모를 빼고 본다 — 분석 요청이 수정 요청을 가리지 않게.
// `analysis` 는 수정 러너의 종결 상태라 뺄 수 없다(scripts/sentry-autofix/lib.mjs withoutAnalyzeNotes 와 같은 기준)
const isAnalyzeNote = (t: string) => /^autofix:(analyze-|analyzing|analyzed)/.test(t)
// 수정 러너가 쓰는 메모 — 분석 러너 메모는 수정 처리 여부와 무관하다
const RUNNER_NOTE = /^autofix:(running|pr|analysis|failed|ready)(\s|$)/

export type FixRequest = {
  fixPending: boolean
  fixRequestAt?: string
  fixRunnerAfter: boolean
  // 대기 중인 요청이 긴급(`request urgent id=`)일 때만 true
  fixUrgent: boolean
}

export function parseFixRequest(comments: Comment[]): FixRequest {
  const valid = comments
    .filter((c) => isValid(c.text))
    .sort((a, b) => Date.parse(b.dateCreated) - Date.parse(a.dateCreated))
  const latest = valid.find((c) => !isAnalyzeNote(c.text.trim()))
  if (!latest || !/^autofix:request(\s|$)/.test(latest.text.trim()))
    return { fixPending: false, fixRunnerAfter: false, fixUrgent: false }
  const t = Date.parse(latest.dateCreated)
  return {
    fixPending: true,
    fixRequestAt: latest.dateCreated,
    fixUrgent: /^autofix:request urgent id=/.test(latest.text.trim()),
    fixRunnerAfter: valid.some(
      (c) => Date.parse(c.dateCreated) > t && RUNNER_NOTE.test(c.text.trim())
    ),
  }
}

export type HistoryEntry = { at: string; kind: AutofixKind; reason?: string }

// 처리 이력 — 유효한 autofix 메모를 시간순(오래된 것 먼저)으로, 최근 limit 건
export function parseHistory(comments: Comment[], limit = 20): HistoryEntry[] {
  return comments
    .filter((c) => isValid(c.text))
    .sort((a, b) => Date.parse(a.dateCreated) - Date.parse(b.dateCreated))
    .map((c) => {
      const [head, arg] = c.text.trim().split('\n')[0].slice('autofix:'.length).split(/\s+/)
      const reason = head === 'failed' || head === 'analyze-failed' ? arg : undefined
      return { at: c.dateCreated, kind: head as AutofixKind, ...(reason ? { reason } : {}) }
    })
    .slice(-limit)
}

export type PreviewLink = { id: string; sha: string; issue: number }

const PREVIEW = /^autofix:preview id=(\S+) sha=([0-9a-f]{16}) issue=(\d{1,7}) sig=[0-9a-f]{32}$/

// 수정안 미리보기 메모(비공개 이슈 번호). 서명 검증은 서버 listComments 가 끝낸 뒤라 여기서는 형식만 본다.
// KNOWN 에 넣지 않아 단계·이력 계산에는 영향이 없다. match 가 있으면 id·sha 가 같은 최신 것만 인정
export function parsePreview(
  comments: Comment[],
  match?: { id?: string; sha?: string }
): PreviewLink | null {
  const found = comments
    .map((c) => ({ m: PREVIEW.exec(c.text.trim().split('\n')[0]), at: Date.parse(c.dateCreated) }))
    .filter(
      (c) =>
        c.m && PENDING_ID.test(c.m[1]) && (!match || (c.m[1] === match.id && c.m[2] === match.sha))
    )
    .sort((a, b) => b.at - a.at)[0]
  return found?.m ? { id: found.m[1], sha: found.m[2], issue: Number(found.m[3]) } : null
}

export const URGENT_QUIET_MS = 86_400_000
export type UrgentState = {
  active: boolean
  since?: string
  by?: 'runner' | 'admin'
  clearedAt?: string
  clearedBy?: 'runner' | 'admin'
}
export const URGENT_NOTE = /^autofix:urgent since=(\S+) by=(runner|admin) sig=[0-9a-f]{32}$/
export const URGENT_CLEAR_NOTE =
  /^autofix:urgent-clear at=(\S+) by=(runner|admin) sig=[0-9a-f]{32}$/

// comments 는 listComments 가 서명 검증한 것. 최신 urgent 가 최신 clear 보다 엄격히 나중이고 lastSeen 이 24h 안이면 active
export function parseUrgent(
  comments: Comment[],
  lastSeen: string,
  now: number = Date.now()
): UrgentState {
  let since: string | undefined
  let by: 'runner' | 'admin' | undefined
  let clearedAt: string | undefined
  let clearedBy: 'runner' | 'admin' | undefined
  for (const c of comments) {
    const line = c.text.trim().split('\n')[0]
    let m = URGENT_NOTE.exec(line)
    if (m && Number.isFinite(Date.parse(m[1]))) {
      if (!since || Date.parse(m[1]) > Date.parse(since))
        [since, by] = [m[1], m[2] as 'runner' | 'admin']
      continue
    }
    m = URGENT_CLEAR_NOTE.exec(line)
    if (
      m &&
      Number.isFinite(Date.parse(m[1])) &&
      (!clearedAt || Date.parse(m[1]) > Date.parse(clearedAt))
    )
      [clearedAt, clearedBy] = [m[1], m[2] as 'runner' | 'admin']
  }
  const quiet = now - Date.parse(lastSeen) < URGENT_QUIET_MS
  const active = !!since && (!clearedAt || Date.parse(since) > Date.parse(clearedAt)) && quiet
  return { active, ...(since ? { since, by } : {}), ...(clearedAt ? { clearedAt, clearedBy } : {}) }
}
