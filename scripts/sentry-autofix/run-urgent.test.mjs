// node --test scripts/sentry-autofix/run-urgent.test.mjs — runDaily --urgent(가짜 deps, docker 없음)
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as lib from './lib.mjs'
import { acquireLock, defaultConfig, parseArgs, runDaily } from './run.mjs'

const SECRET = 's'.repeat(40)
const T0 = Date.parse('2026-12-18T02:00:00Z') // KST 11:00
const NONCE = '20261218-013000-0a1b2c3d' // T0 - 30분
const ISSUE = { id: '111', shortId: 'WORKDECK-APP-1A', title: 't', userCount: 9, count: 20 }
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
const jwt = `${b64u({ alg: 'none' })}.${b64u({ exp: Math.floor(T0 / 1000) + 9 * 86400 })}.sig`
const iso = (ms) => new Date(ms).toISOString()

const urgentNote = (id = ISSUE.id) =>
  lib.urgentNote({
    since: iso(T0 - 3_600_000),
    by: 'runner',
    sig: lib.urgentSig(id, iso(T0 - 3_600_000), SECRET),
  })
const requestText = (id = ISSUE.id, nonce = NONCE) =>
  `autofix:request urgent id=${nonce} sig=${lib.urgentRequestSig(id, nonce, SECRET)}`
const c = (text, agoMs) => ({ text, dateCreated: iso(T0 - agoMs) })

// notes: { [issueId]: comment[] }
function setup({ notes, now = T0, dockerOk = true, issues = [ISSUE] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'urgent-test-'))
  const codexDir = path.join(root, 'codex')
  fs.mkdirSync(codexDir)
  fs.writeFileSync(
    path.join(codexDir, 'auth.json'),
    JSON.stringify({
      auth_mode: 'chatgpt',
      OPENAI_API_KEY: null,
      tokens: { access_token: jwt, account_id: 'a' },
    })
  )
  const envFile = path.join(root, 'env')
  fs.writeFileSync(envFile, `SENTRY_API_TOKEN=tok\nSENTRY_AUTOFIX_NOTE_SECRET=${SECRET}\n`)
  const cfg = {
    ...defaultConfig({ AUTOFIX_STATE_DIR: path.join(root, 'state') }),
    codexDir,
    envFile,
  }
  const log = { comments: [], slack: [], sleeps: 0, events: 0 }
  const store = structuredClone(notes)
  const deps = {
    now: () => now,
    sleep: async () => void log.sleeps++,
    slack: async (t) => void log.slack.push(t),
    log: () => {},
    refreshAuth: async () => ({ ok: false }),
    gitleaks: { available: true },
    freeBytes: () => 1e12,
    docker: async (a) =>
      a[0] === 'info' && !dockerOk
        ? { code: 1, stdout: '', stderr: '' }
        : { code: 0, stdout: a[0] === 'network' ? 'true' : '', stderr: '', timedOut: false },
    addComment: async (id, text) => {
      log.comments.push([id, text])
      store[id].push({ text, dateCreated: iso(now + log.comments.length) })
    },
    fetchPage: async (url) => {
      const u = new URL(url)
      if (u.pathname.endsWith('/issues/'))
        return {
          body: issues.map((i) => ({
            ...i,
            lastSeen: iso(T0 - 600_000),
            firstSeen: iso(T0 - 9e8),
          })),
          link: null,
        }
      if (u.pathname.endsWith('/comments/')) {
        const id = u.pathname.split('/').at(-3)
        return {
          body: store[id].map((x) => ({ data: { text: x.text }, dateCreated: x.dateCreated })),
          link: null,
        }
      }
      if (u.pathname.endsWith('/events/latest/')) {
        log.events++
        return { body: { message: 'boom', entries: [], tags: [] }, link: null }
      }
      throw new Error(`unexpected ${url}`)
    },
  }
  deps.fetchJson = async (url, t) => (await deps.fetchPage(url, t)).body
  return { cfg, deps, log, store }
}
const run = (h) => runDaily({ argv: ['--urgent'], cfg: h.cfg, deps: h.deps })
const okNotes = (extra = []) => ({
  [ISSUE.id]: [c(urgentNote(), 3_600_000), c(requestText(), 1_800_000), ...extra],
})

test('parseArgs: --urgent', () => {
  assert.equal(parseArgs(['--urgent']).urgent, true)
  assert.equal(parseArgs([]).urgent, false)
})

test('서명 맞는 즉시 수정 요청 1건을 처리하고 결과 메모를 남긴다', async () => {
  const h = setup({ notes: okNotes() })
  const r = await run(h)
  assert.equal(r.exitCode, 0)
  assert.equal(r.results.length, 1)
  assert.equal(h.log.comments.length, 1)
  assert.match(h.log.comments[0][1], /^autofix:failed insufficient-/)
  assert.match(h.log.slack[0], /즉시 수정/)
})

test('서명 없는 autofix:request urgent 는 즉시 수정 대상이 아니다', async () => {
  const bad = `autofix:request urgent id=${NONCE} sig=${'0'.repeat(32)}`
  const h = setup({ notes: { [ISSUE.id]: [c(urgentNote(), 3_600_000), c(bad, 1_800_000)] } })
  const r = await run(h)
  assert.deepEqual(
    [r.exitCode, r.results.length, h.log.comments.length, h.log.events],
    [0, 0, 0, 0]
  )
  assert.equal(h.log.slack.length, 0)
})

test('요청 뒤 ready(일일 러너가 먼저 처리)가 있으면 건너뛴다', async () => {
  const ready = `autofix:ready id=20261218-015000-0a1b2c3d sha=${'a'.repeat(16)} sig=${'b'.repeat(32)}`
  const h = setup({ notes: okNotes([c(ready, 600_000)]) })
  const r = await run(h)
  assert.deepEqual([r.results.length, h.log.comments.length, h.log.events], [0, 0, 0])
})

test('요청 뒤 분석 흐름 메모만 있으면 여전히 대상이다', async () => {
  const h = setup({ notes: okNotes([c('autofix:analyze-failed no-source', 600_000)]) })
  const r = await run(h)
  assert.equal(r.results.length, 1)
})

test('lock 사용 중이면 아무것도 쓰지 않고 종료', async () => {
  const h = setup({ notes: okNotes() })
  const lock = acquireLock(h.cfg.stateDir, { now: T0 })
  try {
    const r = await run(h)
    assert.equal(r.exitCode, 0)
    assert.deepEqual(
      [h.log.sleeps, h.log.comments.length, h.log.slack.length, h.log.events],
      [0, 0, 0, 0]
    )
  } finally {
    lock.release()
  }
})

test('보호 구간이면 종료', async () => {
  const now = Date.parse('2026-12-17T19:30:00Z') // KST 04:30
  const h = setup({ notes: okNotes(), now })
  const r = await run(h)
  assert.deepEqual(
    [r.exitCode, r.results.length, h.log.comments.length, h.log.slack.length],
    [0, 0, 0, 0]
  )
})

test('긴급 해제된 이슈의 요청은 처리하지 않는다', async () => {
  const at = iso(T0 - 900_000)
  const clear = lib.urgentClearNote({
    at,
    by: 'admin',
    sig: lib.urgentClearSig(ISSUE.id, at, SECRET),
  })
  const h = setup({ notes: okNotes([c(clear, 900_000)]) })
  const r = await run(h)
  assert.deepEqual([r.results.length, h.log.comments.length, h.log.events], [0, 0, 0])
})

test('사전 점검 실패는 autofix:failed 메모로 남는다', async () => {
  const h = setup({ notes: okNotes(), dockerOk: false })
  const r = await run(h)
  assert.equal(r.exitCode, 1)
  assert.deepEqual(h.log.comments, [[ISSUE.id, 'autofix:failed preflight-failed']])
  assert.match(h.log.slack[0], /사전 점검 실패/)
  // 메모가 남았으니 다음 주기에는 같은 요청을 다시 잡지 않는다
  const again = await run({ ...h, deps: { ...h.deps, now: () => T0 + 600_000 } })
  assert.equal(again.results.length, 0)
  assert.equal(h.log.comments.length, 1)
})

test('후보가 없으면 사전 점검도 Slack 도 없이 조용히 끝난다', async () => {
  const h = setup({ notes: { [ISSUE.id]: [] }, dockerOk: false })
  const r = await run(h)
  assert.deepEqual([r.exitCode, h.log.slack.length, h.log.comments.length], [0, 0, 0])
})

test('사용자 많은 순 1건만 처리한다', async () => {
  const B = { id: '222', shortId: 'WORKDECK-APP-2B', title: 't', userCount: 30, count: 5 }
  const h = setup({
    notes: {
      ...okNotes(),
      [B.id]: [c(urgentNote(B.id), 3_600_000), c(requestText(B.id), 1_800_000)],
    },
    issues: [ISSUE, B],
  })
  const r = await run(h)
  assert.deepEqual(
    r.results.map((x) => x.shortId),
    [B.shortId]
  )
})

test('메모 없이 끝난 요청은 3회 뒤 urgent-retry-exhausted 로 닫는다', async () => {
  // 쓰기 실패 대역: 결과 메모가 남지 않는다
  const h = setup({ notes: okNotes() })
  const real = h.deps.addComment
  h.deps.addComment = async (id, text) => {
    if (text.startsWith('autofix:failed insufficient')) throw new Error('x')
    return real(id, text)
  }
  for (let n = 0; n < 3; n++) await run(h)
  assert.equal(h.log.comments.length, 0)
  const r = await run(h)
  assert.equal(r.results.length, 0)
  assert.deepEqual(h.log.comments, [[ISSUE.id, 'autofix:failed urgent-retry-exhausted']])
})

test('이벤트 조회 실패도 즉시 수정 재시도 횟수에 들어간다', async () => {
  const h = setup({ notes: okNotes() })
  const real = h.deps.fetchPage
  h.deps.fetchPage = async (url, tok) => {
    if (url.includes('/events/latest/')) throw new Error('down')
    return real(url, tok)
  }
  for (let n = 0; n < 3; n++) await run(h)
  assert.equal(h.log.comments.length, 0)
  await run(h)
  assert.deepEqual(h.log.comments, [[ISSUE.id, 'autofix:failed urgent-retry-exhausted']])
})

test('즉시 수정 모드에서 Sentry 목록 조회 실패는 Slack 을 보내지 않는다', async () => {
  const h = setup({ notes: okNotes() })
  const real = h.deps.fetchPage
  h.deps.fetchPage = async (url, tok) => {
    if (url.includes('/issues/?')) throw new Error('sentry down')
    return real(url, tok)
  }
  const r = await run(h)
  assert.equal(r.exitCode, 1)
  assert.equal(h.log.slack.length, 0)
})

test('03:15 이후 보호 구간이면 즉시 수정을 시작하지 않는다', async () => {
  const now = Date.parse('2026-12-17T18:20:00Z') // KST 03:20
  const h = setup({ notes: okNotes(), now })
  const r = await run(h)
  assert.deepEqual([r.exitCode, r.results.length, h.log.events, h.log.slack.length], [0, 0, 0, 0])
})

test('다른 이슈 id 로 서명된 긴급 요청은 무시한다', async () => {
  const h = setup({
    notes: { [ISSUE.id]: [c(urgentNote(), 3_600_000), c(requestText('999'), 1_800_000)] },
  })
  const r = await run(h)
  assert.deepEqual([r.results.length, h.log.comments.length, h.log.events], [0, 0, 0])
})
