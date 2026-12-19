/** @jest-environment node */
import {
  canApprove,
  deriveStage,
  msUntilNextRun,
  parseFixRequest,
  analyzeFailGroup,
  analyzeFailText,
  analyzeRetry,
  parseHistory,
  parsePreview,
  reasonText,
  parseAutofixState,
  parseTriage,
  parseUrgent,
  shouldWriteNote,
  triageReason,
} from '../autofix-status'

const c = (text: string, dateCreated: string) => ({ text, dateCreated })

test('빈 목록·무관한 노트는 none', () => {
  expect(parseAutofixState([]).kind).toBe('none')
  expect(parseAutofixState([c('원인 확인 중', '2026-11-21T01:00:00Z')]).kind).toBe('none')
})

test('API 순서와 무관하게 가장 최근 autofix 노트를 쓴다', () => {
  const s = parseAutofixState([
    c('autofix:failed boom', '2026-11-21T03:00:00Z'),
    c('autofix:request', '2026-11-21T01:00:00Z'),
    c('잡담', '2026-11-21T05:00:00Z'),
  ])
  expect(s).toMatchObject({ kind: 'failed', reason: 'boom', at: '2026-11-21T03:00:00Z' })
})

test('pr URL 은 kaleos-platform GitHub 만 허용', () => {
  const ok = parseAutofixState([
    c('autofix:pr https://github.com/kaleos-platform/x/pull/1', '2026-11-21T01:00:00Z'),
  ])
  expect(ok).toMatchObject({ kind: 'pr', prUrl: 'https://github.com/kaleos-platform/x/pull/1' })
  const bad = parseAutofixState([c('autofix:pr https://evil.example/x', '2026-11-21T01:00:00Z')])
  expect(bad.kind).toBe('pr')
  expect(bad.prUrl).toBeUndefined()
})

test('running until 파싱, analysis 는 추가 텍스트 허용', () => {
  expect(
    parseAutofixState([
      c('autofix:running run=a1 until=2026-11-21T02:00:00Z', '2026-11-21T01:00:00Z'),
    ])
  ).toMatchObject({ kind: 'running', until: '2026-11-21T02:00:00Z' })
  expect(parseAutofixState([c('autofix:analysis\n원인은 ...', '2026-11-21T01:00:00Z')]).kind).toBe(
    'analysis'
  )
})

test('shouldWriteNote 는 같은 상태면 false', () => {
  expect(shouldWriteNote({ kind: 'request' }, 'request')).toBe(false)
  expect(shouldWriteNote({ kind: 'skip' }, 'skip')).toBe(false)
  expect(shouldWriteNote({ kind: 'none' }, 'request')).toBe(true)
  expect(shouldWriteNote({ kind: 'failed' }, 'skip')).toBe(true)
})

describe('parseAutofixState — 리뷰 보강', () => {
  it('모르는 autofix: 노트는 이전 상태를 가리지 않는다', () => {
    expect(
      parseAutofixState([
        { text: 'autofix:skip', dateCreated: '2026-11-20T00:00:00Z' },
        { text: 'autofix:requst', dateCreated: '2026-11-21T00:00:00Z' },
      ]).kind
    ).toBe('skip')
  })
  it('PR 주소는 PR 경로 전체만, 첫 토큰만 받는다', () => {
    const ok = 'https://github.com/kaleos-platform/workdeck-app/pull/1601'
    expect(
      parseAutofixState([{ text: `autofix:pr ${ok} 추가`, dateCreated: '2026-11-21T00:00:00Z' }])
        .prUrl
    ).toBe(ok)
    expect(
      parseAutofixState([
        {
          text: 'autofix:pr https://github.com/kaleos-platform/x',
          dateCreated: '2026-11-21T00:00:00Z',
        },
      ]).prUrl
    ).toBeUndefined()
  })
})

const ID = '20261125-070000-ab12-APP-1'
const SHA = '0123456789abcdef'
const READY = `autofix:ready id=${ID} sha=${SHA} files=2 lines=14 verify=ok review=approve`

test('ready · approve 파싱, id·sha 가 틀리면 무시하고 이전 노트로 돌아간다', () => {
  expect(parseAutofixState([c(READY, '2026-11-25T01:00:00Z')])).toEqual({
    kind: 'ready',
    at: '2026-11-25T01:00:00Z',
    id: ID,
    sha: SHA,
    files: 2,
    lines: 14,
    verify: 'ok',
    review: 'approve',
  })
  expect(
    parseAutofixState([c(`autofix:approve id=${ID} sha=${SHA} by=slack`, '2026-11-25T02:00:00Z')])
  ).toMatchObject({ kind: 'approve', id: ID, sha: SHA, by: 'slack' })
  const s = parseAutofixState([
    c('autofix:request', '2026-11-25T00:00:00Z'),
    c(
      `autofix:ready id=bad sha=${SHA} files=1 lines=1 verify=ok review=approve`,
      '2026-11-25T01:00:00Z'
    ),
    c(`autofix:approve id=${ID} sha=XYZ by=admin`, '2026-11-25T02:00:00Z'),
  ])
  expect(s.kind).toBe('request')
})

test('canApprove 는 최신 ready 의 id·sha 일치만 허용', () => {
  const s = parseAutofixState([c(READY, '2026-11-25T01:00:00Z')])
  expect(canApprove(s, ID, SHA)).toBe(true)
  expect(canApprove(s, ID, 'fedcba9876543210')).toBe(false)
  expect(canApprove({ kind: 'request' }, ID, SHA)).toBe(false)
})

test('canApprove 는 검증 실패·리뷰 차단 ready 를 거부', () => {
  const bad = (t: string) => parseAutofixState([c(t, '2026-11-25T01:00:00Z')])
  expect(canApprove(bad(READY.replace('verify=ok', 'verify=fail')), ID, SHA)).toBe(false)
  expect(canApprove(bad(READY.replace('review=approve', 'review=blocking')), ID, SHA)).toBe(false)
})

test('parseTriage 는 고정 코드만 받고 최신을 쓴다, 상태에는 영향 없음', () => {
  const t = parseTriage([
    c('autofix:triage p=P2 cat=degraded act=confirm', '2026-11-25T01:00:00Z'),
    c('autofix:triage p=P1 cat=data-loss act=fix', '2026-11-25T02:00:00Z'),
    c('autofix:triage p=P9 cat=data-loss act=fix', '2026-11-25T03:00:00Z'),
    c('autofix:triage p=P1 cat=data-loss act=fix extra', '2026-11-25T04:00:00Z'),
  ])
  expect(t).toEqual({ p: 'P1', cat: 'data-loss', act: 'fix', at: '2026-11-25T02:00:00Z' })
  expect(parseTriage([])).toBeNull()
  expect(
    parseAutofixState([c('autofix:triage p=P1 cat=data-loss act=fix', '2026-11-25T02:00:00Z')]).kind
  ).toBe('none')
})

test('deriveStage', () => {
  const t = (act: 'fix' | 'confirm' | 'ignore') =>
    ({ p: 'P1', cat: 'noise', act, at: 'x' }) as const
  expect(deriveStage({ kind: 'none' }, null)).toBe('unjudged')
  expect(deriveStage({ kind: 'none' }, t('fix'))).toBe('fix-planned')
  expect(deriveStage({ kind: 'none' }, t('confirm'))).toBe('confirm')
  expect(deriveStage({ kind: 'none' }, t('ignore'))).toBe('ignore-suggested')
  expect(deriveStage({ kind: 'ready' }, t('fix'))).toBe('approval')
  expect(deriveStage({ kind: 'approve' }, null)).toBe('approved')
  expect(deriveStage({ kind: 'skip' }, t('fix'))).toBe('skipped')
  expect(deriveStage({ kind: 'pr' }, null)).toBe('pr')
})

test('정보 부족 failed → 자동 수정 불가 단계, 사유 첫 토큰·위치 힌트 파싱', () => {
  const s = parseAutofixState([
    c('autofix:failed blocked-label-path loc=worker/src/a.ts:12', '2026-11-30T01:00:00Z'),
  ])
  expect(s).toMatchObject({
    kind: 'failed',
    reason: 'blocked-label-path',
    loc: 'worker/src/a.ts:12',
  })
  expect(deriveStage(s, { p: 'P2', cat: 'noise', act: 'fix', at: 'x' })).toBe('unfixable')
  const m = parseAutofixState([
    c('autofix:failed insufficient-message-only', '2026-11-30T01:00:00Z'),
  ])
  expect(m.loc).toBeUndefined()
  expect(deriveStage(m, null)).toBe('unfixable')
  // 잘못된 위치는 버린다, 수정 실패·모르는 사유는 기존 「실패」
  expect(
    parseAutofixState([c('autofix:failed blocked-label-path loc=../x:1', '2026-11-30T01:00:00Z')])
      .loc
  ).toBeUndefined()
  expect(deriveStage(parseAutofixState([c('autofix:failed fix-failed', 'x')]), null)).toBe('failed')
  expect(deriveStage({ kind: 'failed', reason: 'toString' }, null)).toBe('failed')
  // 수정 요청은 다시 쓸 수 있다
  expect(shouldWriteNote(m, 'request')).toBe(true)
})

test('triageReason 은 코드와 수치로만 만든다', () => {
  const now = Date.parse('2026-11-25T00:00:00Z')
  const t = { p: 'P1', cat: 'data-loss', act: 'fix', at: 'x' } as const
  expect(triageReason(t, { count: 48, userCount: 3, firstSeen: '2026-11-22T12:00:00Z' }, now)).toBe(
    '데이터 누락 · 3일간 48회 · 사용자 3명'
  )
  expect(triageReason(t, { count: 2, userCount: 0, firstSeen: '2026-11-25T00:00:00Z' }, now)).toBe(
    '데이터 누락 · 1일간 2회'
  )
})

describe('분석 요청 노트', () => {
  const N = '20261127-010203-0a1b2c3d'
  const REQ = `autofix:analyze-request id=${N} by=admin sig=${'a'.repeat(32)}`
  const DONE = `autofix:analyzed id=${N} verdict=fix conf=mid auto=yes issue=42 sig=${'b'.repeat(32)}`
  const ING = `autofix:analyzing id=${N} until=2026-11-27T02:00:00Z`

  test('요청·분석 중·완료·실패 파싱과 stage', () => {
    expect(parseAutofixState([c(REQ, '2026-11-27T01:00:00Z')])).toMatchObject({
      kind: 'analyze-request',
      id: N,
      by: 'admin',
    })
    expect(
      parseAutofixState([c(REQ, '2026-11-27T01:00:00Z'), c(ING, '2026-11-27T01:10:00Z')])
    ).toMatchObject({
      kind: 'analyzing',
      until: '2026-11-27T02:00:00Z',
    })
    const done = parseAutofixState([
      c(REQ, '2026-11-27T01:00:00Z'),
      c(DONE, '2026-11-27T01:30:00Z'),
    ])
    expect(done).toMatchObject({
      kind: 'analyzed',
      verdict: 'fix',
      conf: 'mid',
      auto: 'yes',
      issueNumber: 42,
    })
    expect(deriveStage(done, null)).toBe('analyzed')
    expect(deriveStage({ kind: 'analyze-request' }, null)).toBe('analyze-requested')
    expect(deriveStage({ kind: 'analyzing' }, null)).toBe('analyzing')
    const failed = parseAutofixState([c('autofix:analyze-failed gate-pii', '2026-11-27T01:00:00Z')])
    expect(failed).toMatchObject({ kind: 'analyze-failed', reason: 'gate-pii' })
    expect(deriveStage(failed, null)).toBe('analyze-failed')
  })

  test('analyzed 는 직전 요청의 nonce 와 같을 때만 인정, 아니면 무시', () => {
    const OLD = '20261126-010203-ffffffff'
    const mismatch = parseAutofixState([
      c(REQ, '2026-11-27T01:00:00Z'),
      c(DONE.replace(N, OLD), '2026-11-27T01:30:00Z'),
    ])
    expect(mismatch.kind).toBe('analyze-request')
    expect(parseAutofixState([c(DONE, '2026-11-27T01:30:00Z')]).kind).toBe('none')
    // 새 요청이 analyzed 이후에 오면 최신은 새 요청
    expect(
      parseAutofixState([
        c(REQ, '2026-11-27T01:00:00Z'),
        c(DONE, '2026-11-27T01:30:00Z'),
        c(REQ.replace(N, OLD), '2026-11-27T02:00:00Z'),
      ]).kind
    ).toBe('analyze-request')
  })

  test('형식이 틀린 메모는 없는 것으로 본다 (issue 비숫자·잘못된 nonce)', () => {
    const bad = [
      DONE.replace('issue=42', 'issue=https://evil.example'),
      DONE.replace('issue=42', 'issue=12345678'),
      DONE.replace('verdict=fix', 'verdict=boom'),
      REQ.replace('by=admin', 'by=eve'),
      REQ.replace(N, 'abc'),
      'autofix:analyze-failed Bad Code',
      'autofix:analyzing id=x until=y',
    ]
    for (const t of bad) {
      expect(
        parseAutofixState([c(REQ, '2026-11-27T01:00:00Z'), c(t, '2026-11-27T02:00:00Z')]).kind
      ).toBe('analyze-request')
    }
  })

  test('shouldWriteNote(analyze-request): 요청됨·분석 중이면 생략, 만료되면 허용', () => {
    const now = Date.parse('2026-11-27T03:00:00Z')
    expect(shouldWriteNote({ kind: 'none' }, 'analyze-request', now)).toBe(true)
    expect(shouldWriteNote({ kind: 'analyze-request' }, 'analyze-request', now)).toBe(false)
    expect(
      shouldWriteNote({ kind: 'analyzing', until: '2026-11-27T04:00:00Z' }, 'analyze-request', now)
    ).toBe(false)
    expect(
      shouldWriteNote({ kind: 'analyzing', until: '2026-11-27T02:00:00Z' }, 'analyze-request', now)
    ).toBe(true)
    expect(shouldWriteNote({ kind: 'analyze-failed' }, 'analyze-request', now)).toBe(true)
  })

  test('기존 analysis 는 그대로 분석만', () => {
    expect(
      deriveStage(parseAutofixState([c('autofix:analysis', '2026-11-27T01:00:00Z')]), null)
    ).toBe('analysis')
  })
})

test('분석 요청은 수정안 승인 흐름(ready·approve·진행 중 running)을 덮지 않는다', () => {
  const now = Date.parse('2026-11-27T00:00:00Z')
  expect(shouldWriteNote({ kind: 'ready' }, 'analyze-request', now)).toBe(false)
  expect(shouldWriteNote({ kind: 'approve' }, 'analyze-request', now)).toBe(false)
  expect(
    shouldWriteNote({ kind: 'running', until: '2026-11-27T01:00:00Z' }, 'analyze-request', now)
  ).toBe(false)
  expect(
    shouldWriteNote({ kind: 'running', until: '2026-11-26T23:00:00Z' }, 'analyze-request', now)
  ).toBe(true)
})

const AN_REQ = 'autofix:analyze-request id=20261214-020000-abcd1234 by=admin sig=' + 'a'.repeat(32)

test('수정 요청 → 분석 요청 → 분석 실패여도 fixPending 유지', () => {
  const notes = [
    c('autofix:request', '2026-12-14T01:00:00Z'),
    c(AN_REQ, '2026-12-14T02:00:00Z'),
    c('autofix:analyze-failed insufficient-no-context', '2026-12-14T02:10:00Z'),
  ]
  expect(parseAutofixState(notes).kind).toBe('analyze-failed')
  expect(parseFixRequest(notes)).toMatchObject({
    fixPending: true,
    fixRequestAt: '2026-12-14T01:00:00Z',
    fixRunnerAfter: false, // 분석 러너 메모는 수정 처리로 보지 않는다
  })
})

test('수정 요청 뒤 수정 결과가 있으면 fixPending 아님, 요청 없으면 아님', () => {
  expect(
    parseFixRequest([
      c('autofix:request', '2026-12-14T01:00:00Z'),
      c('autofix:failed boom', '2026-12-14T04:40:00Z'),
    ]).fixPending
  ).toBe(false)
  expect(parseFixRequest([c(AN_REQ, '2026-12-14T02:00:00Z')]).fixPending).toBe(false)
  expect(parseFixRequest([c('autofix:request', '2026-12-14T01:00:00Z')])).toMatchObject({
    fixPending: true,
    fixRunnerAfter: false,
  })
})

test('처리 이력은 시간순·유효 메모만·사유 포함', () => {
  const h = parseHistory([
    c('autofix:analyze-failed insufficient-no-context', '2026-12-14T02:10:00Z'),
    c('잡담', '2026-12-14T01:30:00Z'),
    c('autofix:request', '2026-12-14T01:00:00Z'),
  ])
  expect(h).toEqual([
    { at: '2026-12-14T01:00:00Z', kind: 'request' },
    { at: '2026-12-14T02:10:00Z', kind: 'analyze-failed', reason: 'insufficient-no-context' },
  ])
  expect(reasonText('insufficient-no-context')).toContain('근거가 없음')
  expect(reasonText('insufficient-library-only')).toContain('라이브러리')
})

test('다음 정기 처리까지 시간(KST 04:30)', () => {
  // 2026-12-14T18:30:00Z = KST 12-15 03:30 → 1시간
  expect(msUntilNextRun(Date.parse('2026-12-14T18:30:00Z'))).toBe(3_600_000)
  // KST 04:30 정각이면 다음날 → 24시간
  expect(msUntilNextRun(Date.parse('2026-12-14T19:30:00Z'))).toBe(86_400_000)
})

test('분석 실패 코드 그룹 분류', () => {
  expect(analyzeFailGroup('insufficient-no-context')).toBe('insufficient')
  for (const code of [
    'source-fragment-analysis-md',
    'token-leak-x',
    'pii-email',
    'gitleaks-found',
    'analysis-too-long',
    'verdict-invalid',
    'env-file-in-export',
  ])
    expect(analyzeFailGroup(code)).toBe('safety')
  for (const code of [
    'analyze-timeout',
    'sentry-fetch-failed',
    'disk-low',
    'gitleaks-error',
    'analysis-missing-or-unsafe',
    'analysis-invalid-utf8',
    undefined,
  ])
    expect(analyzeFailGroup(code)).toBe('transient')
  expect(analyzeFailText('insufficient-no-context')).toBe(
    '제목·경로 정보가 없어 분석할 근거가 없음'
  )
  expect(analyzeFailText('pii-email')).toMatch(/게시하지 않았습니다/)
})

describe('analyzeRetry 연속 실패 규칙', () => {
  const h = (kind: string, reason?: string, i = 0) => ({
    at: `2026-12-17T0${i}:00:00Z`,
    kind: kind as never,
    ...(reason ? { reason } : {}),
  })
  const SAFE = 'source-fragment-analysis-md'
  it('정보 부족은 1회에도 숨긴다', () => {
    const r = analyzeRetry(
      [h('analyze-failed', 'insufficient-no-context')],
      'insufficient-no-context'
    )
    expect(r.retry).toBe(false)
    expect(r.hint).toMatch(/직접 확인 필요/)
  })
  it('안전 차단은 1회까지 허용, 2연속이면 숨김(수정 흐름·요청 메모는 무시)', () => {
    expect(analyzeRetry([h('analyze-failed', SAFE)], SAFE).retry).toBe(true)
    const two = [
      h('analyze-failed', SAFE, 1),
      h('analyze-request', undefined, 2),
      h('analyzing', undefined, 3),
      h('failed', 'boom', 4),
      h('analyze-failed', SAFE, 5),
    ]
    expect(analyzeRetry(two, SAFE)).toEqual({ retry: false, hint: '반복 실패 — 직접 확인 필요' })
  })
  it('analyzed 이후·다른 그룹 실패가 끼면 다시 센다', () => {
    const reset = [
      h('analyze-failed', SAFE, 1),
      h('analyzed', undefined, 2),
      h('analyze-failed', SAFE, 3),
    ]
    expect(analyzeRetry(reset, SAFE).retry).toBe(true)
    const mixed = [
      h('analyze-failed', SAFE, 1),
      h('analyze-failed', 'analyze-timeout', 2),
      h('analyze-failed', SAFE, 3),
    ]
    expect(analyzeRetry(mixed, SAFE).retry).toBe(true)
  })
  it('일시 오류는 항상 허용', () => {
    const t = [1, 2, 3].map((i) => h('analyze-failed', 'analyze-timeout', i))
    expect(analyzeRetry(t, 'analyze-timeout').retry).toBe(true)
  })
})

describe('parsePreview', () => {
  const ID = '20261125-070000-ab12-APP-1'
  const SHA = '0123456789abcdef'
  const note = (id: string, sha: string, issue: number | string, at: string) =>
    c(`autofix:preview id=${id} sha=${sha} issue=${issue} sig=${'a'.repeat(32)}`, at)
  it('형식이 맞는 최신 메모를 읽고 단계·이력에는 영향이 없다', () => {
    const cs = [
      c(
        `autofix:ready id=${ID} sha=${SHA} files=1 lines=2 verify=ok review=approve`,
        '2026-12-17T01:00:00Z'
      ),
      note(ID, SHA, 7, '2026-12-17T01:00:01Z'),
      note(ID, SHA, 9, '2026-12-17T01:00:02Z'),
    ]
    expect(parsePreview(cs, { id: ID, sha: SHA })).toEqual({ id: ID, sha: SHA, issue: 9 })
    expect(parseAutofixState(cs).kind).toBe('ready')
    expect(parseHistory(cs).map((e) => e.kind)).toEqual(['ready'])
  })
  it('id·sha 가 다르면 연결하지 않는다', () => {
    const cs = [note(ID, SHA, 7, '2026-12-17T01:00:01Z')]
    expect(parsePreview(cs, { id: ID, sha: 'f'.repeat(16) })).toBeNull()
    expect(parsePreview(cs, { id: '20261125-070000-ab12-OTHER', sha: SHA })).toBeNull()
  })
  it('형식이 틀리면 무시(번호 자릿수·sha)', () => {
    expect(parsePreview([note(ID, SHA, '12345678', '2026-12-17T01:00:01Z')])).toBeNull()
    expect(parsePreview([note(ID, 'xyz', 3, '2026-12-17T01:00:01Z')])).toBeNull()
  })
})

describe('parseUrgent', () => {
  const NOW = Date.parse('2026-12-18T12:00:00Z')
  const LAST = '2026-12-18T11:00:00Z'
  const u = (t: string, by = 'runner') =>
    c(`autofix:urgent since=${t} by=${by} sig=${'a'.repeat(32)}`, t)
  const k = (t: string) => c(`autofix:urgent-clear at=${t} by=admin sig=${'b'.repeat(32)}`, t)

  test('urgent 만 있으면 active', () => {
    expect(parseUrgent([u('2026-12-18T10:00:00Z')], LAST, NOW)).toEqual({
      active: true,
      since: '2026-12-18T10:00:00Z',
      by: 'runner',
    })
  })
  test('clear 가 더 늦으면 비활성(clearedAt), 같은 시각도 비활성, urgent 가 더 늦으면 다시 활성', () => {
    const t1 = '2026-12-18T10:00:00Z'
    const t2 = '2026-12-18T10:30:00Z'
    const r = parseUrgent([u(t1), k(t2)], LAST, NOW)
    expect(r.active).toBe(false)
    expect(r.clearedAt).toBe(t2)
    expect(parseUrgent([u(t1), k(t1)], LAST, NOW).active).toBe(false)
    expect(parseUrgent([u(t1), k(t1), u(t2, 'admin')], LAST, NOW)).toMatchObject({
      active: true,
      by: 'admin',
      since: t2,
    })
  })
  test('lastSeen 24시간+1ms 전이면 비활성, 정확히 24시간 전도 비활성(경계)', () => {
    const e = [u('2026-12-17T00:00:00Z')]
    expect(parseUrgent(e, new Date(NOW - 86_400_000 - 1).toISOString(), NOW).active).toBe(false)
    expect(parseUrgent(e, new Date(NOW - 86_400_000).toISOString(), NOW).active).toBe(false)
    expect(parseUrgent(e, new Date(NOW - 86_399_999).toISOString(), NOW).active).toBe(true)
  })
  test('없으면 inactive', () => {
    expect(parseUrgent([], LAST, NOW)).toEqual({ active: false })
  })
})

test('analyze-request by=runner 도 분석 요청 상태', () => {
  const t = `autofix:analyze-request id=20261218-010203-0a1b2c3d by=runner sig=${'a'.repeat(32)}`
  expect(parseAutofixState([c(t, '2026-12-18T01:02:03Z')]).kind).toBe('analyze-request')
})

test('parseFixRequest fixUrgent: 대기 중 요청이 request urgent id= 일 때만 true', () => {
  const z = '0'.repeat(32)
  const urgent = c(
    `autofix:request urgent id=20261218-010203-0a1b2c3d sig=${z}`,
    '2026-12-18T01:00:00Z'
  )
  expect(parseFixRequest([urgent])).toMatchObject({ fixPending: true, fixUrgent: true })
  expect(parseFixRequest([c('autofix:request', '2026-12-18T01:00:00Z')]).fixUrgent).toBe(false)
  expect(parseFixRequest([urgent, c('autofix:request', '2026-12-18T02:00:00Z')]).fixUrgent).toBe(
    false
  )
})
