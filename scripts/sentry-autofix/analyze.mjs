#!/usr/bin/env node
// 운영자의 "분석 요청"(Sentry 노트 autofix:analyze-request)을 받아 코드 수정 없이 원인·영향을 분석하고
// 비공개 저장소 이슈로 게시하는 호스트 poller. launchd 10분 주기, 회당 1건. publish.mjs 와 같은 run lock.
// Sentry 에는 고정 코드 노트(analyzing·analyzed·analyze-failed)만 쓴다. AI 문장은 이슈 본문에만 간다.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as lib from './lib.mjs'
import {
  MIN,
  acquireLock,
  cleanDir,
  codexCmd,
  codexHome,
  decodeUtf8,
  defaultConfig,
  killRun,
  makeRunId,
  makeStepRunner,
  parseArgs,
  parseEnvFile,
  promptText,
  readAuth,
  readSafeBuf,
  realDeps,
  makeKnown,
  scanTexts,
  sh,
  startProxy,
  watched,
} from './run.mjs'

const ADMIN_ERRORS_URL = 'https://admin.workdeck.work/admin/errors'

const ANALYZE_LIMIT = 25 * MIN // 분석 컨테이너
const TOTAL_LIMIT = 30 * MIN // 소스 준비·프록시 포함 전체
const UNTIL_MS = 40 * MIN // analyzing 노트 유효 시간
const MAX_ATTEMPTS = 3 // 일시 오류 연속 횟수(10분 주기)를 넘으면 analyze-failed
const SHORT_ID = /^[A-Za-z0-9-]{3,40}$/

class Fail extends Error {
  constructor(code, { transient = false } = {}) {
    super(code)
    this.code = code
    this.transient = transient
  }
}

export const inBlackout = lib.inBlackout

const writeJsonAtomic = (file, obj) => {
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 })
  fs.renameSync(tmp, file)
}

const firstLine = (s) =>
  String(s ?? '')
    .split('\n')[0]
    .replace(/\r$/, '')

export async function analyzeRun({ cfg, deps }) {
  const log = deps.log ?? console.log
  const results = []
  try {
    fs.mkdirSync(path.join(cfg.stateDir, 'heartbeat'), { recursive: true, mode: 0o700 })
    fs.writeFileSync(
      path.join(cfg.stateDir, 'heartbeat', 'analyze'),
      new Date(deps.now()).toISOString()
    )
  } catch {} // 하트비트 실패가 분석을 막지 않는다
  if (inBlackout(deps.now())) return { exitCode: 0, results }
  const lock = acquireLock(cfg.stateDir, { maxMs: cfg.lockMaxMs, now: deps.now() })
  if (!lock) return { exitCode: 0, results } // run·publish 진행 중 — 조용히 종료
  try {
    const env = parseEnvFile(cfg.envFile) ?? {}
    const secret = env.SENTRY_AUTOFIX_NOTE_SECRET
    const token = env.SENTRY_API_TOKEN
    if (!token || !secret || secret.length < 32) {
      log('SENTRY_API_TOKEN 또는 서명 키(SENTRY_AUTOFIX_NOTE_SECRET 32자 이상) 없음 — 건너뜀')
      return { exitCode: 0, results }
    }
    if (!readAuth(cfg)) {
      log('전용 Codex 로그인 없음 — 건너뜀')
      return { exitCode: 0, results }
    }
    const org = encodeURIComponent(env.SENTRY_ORG ?? 'kaleos')
    const project = encodeURIComponent(env.SENTRY_PROJECT ?? 'workdeck-app')
    const stateRoot = path.join(cfg.stateDir, 'analyze')
    fs.mkdirSync(stateRoot, { recursive: true, mode: 0o700 })
    const stateFile = (issueId, nonce) => path.join(stateRoot, `${issueId}-${nonce}.json`)
    const readState = (issueId, nonce) => {
      try {
        return JSON.parse(fs.readFileSync(stateFile(issueId, nonce), 'utf8'))
      } catch {
        return null
      }
    }

    const get = (p) => deps.fetchJson(`https://sentry.io/api/0${p}`, token)
    const getPage = async (p) =>
      deps.fetchPage
        ? deps.fetchPage(`https://sentry.io/api/0${p}`, token)
        : { body: await get(p), link: null }
    const notesOf = async (id) =>
      (await get(`/organizations/${org}/issues/${id}/comments/`)).map((c) => ({
        text: c.data?.text ?? '',
        dateCreated: c.dateCreated,
      }))

    // ---- 미해결 이슈 + 코멘트 수집(조회 오류는 이번 주기 중단, 부작용 없음) ----
    let issues
    const comments = new Map()
    try {
      const q = new URLSearchParams({
        query: 'is:unresolved environment:production lastSeen:-14d',
        statsPeriod: '14d',
        sort: 'user',
        limit: '100',
      })
      const raw = []
      let cursor = null
      for (let page = 0; page < 10; page++) {
        const qs = new URLSearchParams(q)
        if (cursor) qs.set('cursor', cursor)
        const res = await getPage(`/projects/${org}/${project}/issues/?${qs}`)
        raw.push(...res.body)
        cursor = lib.nextCursor(res.link)
        if (!cursor || raw.length >= lib.MAX_ISSUES_COLLECT) break
      }
      issues = raw.slice(0, lib.MAX_ISSUES_COLLECT).map((i) => ({
        id: String(i.id),
        shortId: String(i.shortId),
        title: String(i.title),
        culprit: String(i.culprit ?? ''),
        metadata: { type: i.metadata?.type },
        level: i.level,
        firstSeen: i.firstSeen,
        lastSeen: i.lastSeen,
        count: Number(i.count),
        userCount: Number(i.userCount ?? 0),
        projectId: i.project?.id === undefined ? undefined : String(i.project.id),
      }))
      for (let n = 0; n < issues.length; n += 10)
        await Promise.all(
          issues.slice(n, n + 10).map(async (i) => {
            try {
              comments.set(i.id, await notesOf(i.id))
            } catch {} // 그 이슈만 건너뛴다
          })
        )
    } catch {
      log('Sentry 조회 실패 — 이번 주기 중단')
      return { exitCode: 0, results }
    }

    // ---- 긴급: 지정 → 분석 재조정(분석 후보가 없어도 실행) ----
    const urgentIds = await urgentPass({ issues, comments, secret, org, getPage, cfg, deps, log })

    // ---- 선정: 회당 1건(활성 긴급 이슈 먼저) ----
    let issue
    let pick
    const ordered = [...issues].sort((a, b) => urgentIds.has(b.id) - urgentIds.has(a.id))
    for (const i of ordered) {
      if (!/^\d{1,20}$/.test(i.id) || !comments.has(i.id)) continue
      pick = lib.pickAnalysis({
        comments: comments.get(i.id),
        issueId: i.id,
        secret,
        now: deps.now(),
        stateOf: (nonce) => readState(i.id, nonce),
      })
      if (pick) {
        issue = i
        break
      }
    }
    if (!issue) return { exitCode: 0, results }
    if (inBlackout(deps.now())) return { exitCode: 0, results } // 수집이 길어져 시간대에 들어왔으면 시작 안 함

    // ---- 처리 ----
    const { nonce } = pick
    const issueId = issue.id
    const shortId = issue.shortId
    const saveState = (st) => writeJsonAtomic(stateFile(issueId, nonce), st)
    let st = readState(issueId, nonce) ?? { stage: 'started' }
    st = { ...st, attempts: (st.attempts ?? 0) + 1 }
    saveState(st)
    const slack = async (text) => {
      try {
        await deps.slack(text)
      } catch {}
    }
    const putNote = async (text) => {
      if (cfg.noWrite) return void log(`[no-write] ${issueId}: ${text}`)
      await deps.addComment(issueId, text)
    }
    const run = (cmd, args) => deps.run(cmd, args, { timeout: 300_000 })

    const fail = async (code) => {
      const c = lib.analyzeFailCode(code)
      try {
        await putNote(lib.analyzeFailedNote(c))
      } catch {
        log(`${shortId}: 실패 노트 쓰기 실패`)
      }
      saveState({ ...st, stage: 'failed', code: c })
      results.push({ shortId, status: 'failed', code: c })
      await slack(`분석 실패 ${shortId} ${c}\n어드민: ${ADMIN_ERRORS_URL}`)
    }

    try {
      // 1) 분석(이미 결과가 있거나 이슈가 만들어졌으면 건너뜀)
      if (!st.result && st.issueNumber === undefined) {
        if (!SHORT_ID.test(shortId)) throw new Fail('bad-shortid')
        let event
        try {
          event = await get(`/organizations/${org}/issues/${issueId}/events/latest/`)
        } catch {
          throw new Fail('sentry-event-failed', { transient: true })
        }
        try {
          await putNote(
            lib.analyzingNote({
              nonce,
              until: new Date(deps.now() + UNTIL_MS).toISOString(),
            })
          )
        } catch {
          throw new Fail('note-write-failed', { transient: true })
        }
        const out = await runAnalysis({ cfg, deps, issue, event })
        const body = lib.buildAnalysisIssueBody({
          nonce,
          shortId,
          verdict: out.verdict,
          conf: out.conf,
          auto: out.auto,
          analysis: out.analysis,
          basis: out.basis,
        })
        st = { ...st, result: { verdict: out.verdict, conf: out.conf, auto: out.auto, body } }
        saveState(st)
      }
      const { verdict, conf, auto, body } = st.result

      // --no-write 는 외부 쓰기(이슈·Sentry 메모·Slack) 전부 끔 — 이슈 본문은 로그로만
      if (cfg.noWrite) {
        log(`[no-write] ${shortId} 이슈 본문:\n${body}`)
        saveState({ ...st, stage: 'done' })
        results.push({ shortId, status: 'no-write' })
        return { exitCode: 0, results }
      }

      // 2) 이슈 게시: 첫 줄 `요청 ID: <nonce>` 로 먼저 찾고(검색 색인 지연 회피 — 로컬 비교), 없을 때만 만든다
      if (st.issueNumber === undefined) {
        const header = `요청 ID: ${nonce}`
        let n
        try {
          n = lib.findOrCreateAnalysisIssue({
            run,
            header,
            title: `[Sentry 분석] ${shortId} ${lib.VERDICT_KO[verdict]}`,
            body,
            bodyFile: path.join(stateRoot, `${issueId}-${nonce}.body.md`),
          })
        } catch (e) {
          throw new Fail(e.message, { transient: true })
        }
        st = { ...st, stage: 'issue-created', issueNumber: n, result: { verdict, conf, auto } } // 본문 사본은 남기지 않는다
        saveState(st) // 생성 직후 기록 — 이후 실패해도 같은 요청으로 이슈가 또 만들어지지 않는다
      }
      const n = st.issueNumber

      // 3) 완료 메모 직전 재조회: 분석 도중 운영자가 skip·request·새 분석 요청을 남겼으면 덮어쓰지 않는다
      let fresh
      try {
        fresh = await notesOf(issueId)
      } catch {
        throw new Fail('sentry-notes-failed', { transient: true })
      }
      const ownStart = fresh
        .filter((c) => lib.ANALYZING.exec(firstLine(c.text))?.[1] === nonce)
        .map((c) => Date.parse(c.dateCreated))
      const boundary = ownStart.length ? Math.max(...ownStart) : Date.parse(pick.requestAt)
      const superseded = fresh.some((c) => {
        if (!(Date.parse(c.dateCreated) > boundary)) return false
        const line = firstLine(c.text).trim()
        if (/^autofix:(skip|request)(\s|$)/.test(line)) return true
        const rq = lib.parseAnalyzeRequest(line, issueId, secret)
        return !!rq && rq.nonce !== nonce
      })
      if (!superseded) {
        const note = lib.analyzedNote({
          nonce,
          verdict,
          conf,
          auto,
          issue: n,
          sig: lib.analyzedSig(issueId, nonce, verdict, conf, auto, n, secret),
        })
        try {
          await putNote(note)
        } catch {
          throw new Fail('note-write-failed', { transient: true })
        }
      }
      saveState({ ...st, stage: 'done' })
      results.push({ shortId, status: superseded ? 'superseded' : 'analyzed', issue: n })
      await slack(
        `분석 완료 ${shortId} ${lib.VERDICT_KO[verdict]} · 러너 자동 수정 ${auto === 'yes' ? '가능' : '불가'}\n` +
          `분석: https://github.com/${lib.ANALYZE_REPO}/issues/${n}\n어드민: ${ADMIN_ERRORS_URL}`
      )
    } catch (e) {
      const code = e instanceof Fail ? e.code : 'analyze-error'
      const transient = e instanceof Fail ? e.transient : true
      if (!transient || st.attempts >= MAX_ATTEMPTS) await fail(code)
      else log(`${shortId}: 일시 오류 ${code} (${st.attempts}/${MAX_ATTEMPTS})`)
    }
    return { exitCode: 0, results }
  } finally {
    lock.release()
  }
}

const HOUR = 3_600_000
const URGENT_CAP = 3 // 주기당 지정·분석 요청 각 상한

// 최근 1시간 이슈별 발생·사용자 수. 실패하면 null(긴급 판정만 건너뜀)
async function fetchHourStats({ org, projectId, getPage, now, log }) {
  try {
    const q = new URLSearchParams({
      project: projectId,
      query: 'is:unresolved environment:production',
      start: new Date(now - HOUR).toISOString(),
      end: new Date(now).toISOString(),
      limit: '100',
    })
    const stats = new Map()
    let cursor = null
    for (let page = 0; page < 5; page++) {
      const qs = new URLSearchParams(q)
      if (cursor) qs.set('cursor', cursor)
      const res = await getPage(`/organizations/${org}/issues/?${qs}`)
      for (const i of res.body)
        stats.set(String(i.id), {
          count1h: Number(i.count) || 0,
          users1h: Number(i.userCount) || 0,
        })
      cursor = lib.nextCursor(res.link)
      if (!cursor) break
    }
    return stats
  } catch {
    log('1시간 통계 조회 실패 — 긴급 판정 건너뜀')
    return null
  }
}

// 반환: 활성 긴급 이슈 id 집합. 쓰기·Slack 실패는 log 만(다음 주기에 재조정)
async function urgentPass({ issues, comments, secret, org, getPage, cfg, deps, log }) {
  const now = deps.now()
  const active = new Set()
  const put = async (id, text) => {
    if (cfg.noWrite) return void log(`[no-write] ${id}: ${text}`)
    await deps.addComment(id, text)
  }
  const projectId = issues.find((i) => i.projectId)?.projectId
  const hour = projectId ? await fetchHourStats({ org, projectId, getPage, now, log }) : null
  let designated = 0
  const states = []
  const sinceOf = new Map()
  for (const i of issues) {
    const cs = comments.get(i.id)
    if (!/^\d{1,20}$/.test(i.id) || !cs) continue
    const u = lib.parseUrgent(cs, { issueId: i.id, secret, lastSeen: i.lastSeen, now })
    const open = u.since && (!u.clearedAt || Date.parse(u.since) > Date.parse(u.clearedAt))
    try {
      // 24시간 조용해진 긴급은 해제 메모를 남겨, 나중의 새 이벤트가 옛 긴급을 되살리지 못하게 한다
      if (open && !u.active && !(now - Date.parse(i.lastSeen) < lib.URGENT.quietMs)) {
        const at = new Date(now).toISOString()
        await put(
          i.id,
          lib.urgentClearNote({ at, by: 'runner', sig: lib.urgentClearSig(i.id, at, secret) })
        )
        continue
      }
      if (!u.active) {
        const st = hour?.get(i.id)
        const p1 =
          lib.latestTriage(cs)?.p === 'P1' && now - Date.parse(i.lastSeen) < lib.URGENT.p1RecentMs
        // 운영자가 직접 해제한 긴급만 24시간 재지정을 막는다 — 러너 자동 해제 뒤 재발은 바로 다시 지정
        const held =
          u.clearedBy === 'admin' && now - Date.parse(u.clearedAt) < lib.URGENT.clearHoldMs
        if (designated < URGENT_CAP && !held && ((st && lib.isUrgentByStats(st)) || p1)) {
          const since = new Date(now).toISOString()
          await put(
            i.id,
            lib.urgentNote({ since, by: 'runner', sig: lib.urgentSig(i.id, since, secret) })
          )
          designated++
          active.add(i.id)
          states.push(i)
          sinceOf.set(i.id, since)
          try {
            if (!cfg.noWrite)
              await deps.slack(
                `긴급 ${i.shortId} 1시간 ${st?.count1h ?? 0}회·사용자 ${st?.users1h ?? 0}명 — 분석 시작 · ${ADMIN_ERRORS_URL}`
              )
          } catch {
            log(`${i.shortId}: 긴급 Slack 실패`)
          }
        }
        continue
      }
      active.add(i.id)
      states.push(i)
      sinceOf.set(i.id, u.since)
    } catch {
      log(`${i.shortId}: 긴급 메모 쓰기 실패`)
    }
  }
  // 분석 재조정: 분석 계열 최신 메모가 없거나 만료된 활성 긴급 이슈에 요청 작성
  let requested = 0
  for (const i of states) {
    if (requested >= URGENT_CAP) break
    const cs = comments.get(i.id)
    const rank = (c) => Date.parse(c.dateCreated)
    const last = cs
      .filter((c) => {
        const line = c.text.trim().split('\n')[0]
        if (/^autofix:analyze-request(\s|$)/.test(line))
          return !!lib.parseAnalyzeRequest(line, i.id, secret)
        return /^autofix:(analyzing|analyzed|analyze-failed)(\s|$)/.test(line)
      })
      .sort((a, b) => rank(a) - rank(b))
      .at(-1)
    if (last) {
      const line = last.text.trim().split('\n')[0]
      const nonce =
        lib.parseAnalyzeRequest(line, i.id, secret)?.nonce ?? lib.ANALYZING.exec(line)?.[1]
      // 요청·진행 중은 24시간 안이면 둔다. analyzed·analyze-failed 는 현재 긴급 지정 이후 것이면 그대로 두고(실패 자동 재시도 없음),
      // 지정보다 앞선 것이면 새 긴급 건으로 다시 분석한다
      if (nonce ? lib.analyzeFresh(nonce, now) : rank(last) >= Date.parse(sinceOf.get(i.id)))
        continue
    }
    const d = new Date(now).toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-')
    const nonce = `${d}-${crypto.randomBytes(4).toString('hex')}`
    try {
      const text = `autofix:analyze-request id=${nonce} by=runner sig=${lib.analyzeRequestSig(i.id, nonce, secret)}`
      await put(i.id, text)
      // 같은 주기의 분석 선정이 이 요청을 보도록 메모리 목록에도 넣는다
      if (!cfg.noWrite) cs.push({ text, dateCreated: new Date(now).toISOString() })
      requested++
    } catch {
      log(`${i.shortId}: 긴급 분석 요청 쓰기 실패`)
    }
  }
  return active
}

// 분석 컨테이너 1회. 소스는 읽기 전용 마운트, 설치·patch·검증 없음. 호스트 검사를 모두 통과해야 결과를 돌려준다
async function runAnalysis({ cfg, deps, issue, event }) {
  const log = deps.log ?? console.log
  const cls = lib.classifyForAnalysis(issue, event)
  if (cls.mode === 'none') throw new Fail(cls.reason)
  const limited = cls.mode === 'limited'
  const facts = limited ? lib.extractLimitedFacts(issue, event) : lib.extractFacts(issue, event)
  const runId = makeRunId(deps.now())
  const root = path.join(cfg.stateDir, 'analyze-work', runId)
  const d = Object.fromEntries(['repo', 'base', 'ctx', 'out'].map((k) => [k, path.join(root, k)]))
  fs.mkdirSync(root, { recursive: true, mode: 0o700 })
  for (const k of ['ctx', 'out']) fs.mkdirSync(d[k])
  const auth = readAuth(cfg)
  const windows = lib.tokenWindows(auth ? [auth] : [])
  let proxy = null
  try {
    const { value: prep, diskLow } = await watched(
      cfg,
      deps,
      runId,
      TOTAL_LIMIT,
      async (deadline) => {
        let prep
        try {
          prep = await deps.prepareSource({ repoDir: d.repo, baseDir: d.base })
        } catch {
          throw new Fail('source-prepare-failed', { transient: true })
        }
        // .env 류가 export 에 있으면 모델이 읽을 수 있다 — 중단(예시 파일 제외)
        const rels = fs.readdirSync(d.base, { recursive: true }).map((p) => String(p))
        if (rels.some((f) => /(^|[\\/])\.env/.test(f) && !/\.(example|sample|template)$/.test(f)))
          throw new Fail('env-file-in-export')
        const context = limited ? lib.buildLimitedContext(facts) : lib.buildContext(facts)
        fs.writeFileSync(path.join(d.ctx, 'context.md'), context)
        fs.writeFileSync(
          path.join(d.ctx, 'prompt.md'),
          `${promptText(limited ? 'analyze-limited.md' : 'analyze.md')}\n\n${context}`
        )
        // run 마다 임의 비밀값: 프록시와 codex 는 env 파일로만 받는다
        const secret = crypto.randomBytes(32).toString('hex')
        try {
          proxy = await startProxy({ cfg, deps, runId, secret, tag: '-analyze' })
        } catch {
          throw new Fail('proxy-start-failed', { transient: true })
        }
        const steps = makeStepRunner({
          cfg,
          deps,
          runId,
          deadline,
          issueDir: root,
          safeId: 'analyze',
        })
        let r
        try {
          r = await steps.run('analyze', {
            net: cfg.intNet,
            image: cfg.codexImage,
            memory: '4g',
            cpus: 2,
            limitMs: ANALYZE_LIMIT,
            workdir: '/work/repo',
            mounts: [
              { host: d.base, ctr: '/work/repo', ro: true },
              { host: d.ctx, ctr: '/ctx', ro: true },
              { host: d.out, ctr: '/out' },
            ],
            tmpfs: [codexHome],
            env: {
              CODEX_HOME: '/codex-home',
              HOME: '/tmp',
              MODEL: cfg.model,
              PROXY_URL: `http://${proxy}:8080/v1`,
            },
            secretEnv: { AUTOFIX_SECRET: secret },
            cmd: [
              'sh',
              '-c',
              `${codexCmd('/work/repo', '/out/last-message.txt')} < /ctx/prompt.md`,
            ],
          })
        } catch (e) {
          throw new Fail(e?.message === 'deadline' ? 'analyze-timeout' : 'analyze-error', {
            transient: e?.message !== 'deadline',
          })
        }
        if (r.timedOut) throw new Fail('analyze-timeout')
        if (r.code !== 0) throw new Fail('analyze-exec-failed', { transient: true })
        return prep
      }
    )
    if (diskLow) throw new Fail('disk-low', { transient: true })

    // ---- 호스트 검사: 하나라도 걸리면 이슈를 올리지 않는다 ----
    const aBuf = readSafeBuf(path.join(d.out, 'analysis.md'), 64 * 1024)
    const vBuf = readSafeBuf(path.join(d.out, 'verdict.json'), 64 * 1024)
    const reasons = []
    let analysis = aBuf === null ? null : decodeUtf8(aBuf)
    const verdictText = vBuf === null ? null : decodeUtf8(vBuf)
    if (aBuf === null) reasons.push('analysis-missing-or-unsafe')
    else if (analysis === null) reasons.push('analysis-invalid-utf8')
    const parsed = verdictText === null ? null : lib.parseAnalyzeOutput(verdictText)
    if (!parsed) reasons.push('verdict-invalid')
    if (analysis !== null) {
      for (const x of lib.checkText(analysis, { analysis: true })) reasons.push(`analysis-${x}`)
      for (const x of lib.analysisPiiHits(analysis)) reasons.push(`pii-${x}`)
      // 마크다운 백틱은 서식일 뿐이다 — 원문·분석 양쪽에서 빼고 대조한다(`코드` 인용이 조각 검사에 오탐되지 않게)
      const nb = (x) => String(x).replaceAll('`', '')
      const sfacts = {
        ...facts,
        message: nb(facts.message),
        rawMessages: facts.rawMessages.map(nb),
      }
      // 원문 조각은 지우고 게시한다. 토큰·PII·gitleaks 는 지우지 않고 아래 검사에서 그대로 실패시킨다
      if (lib.hasTokenLeak(nb(analysis), windows)) reasons.push('token-leak:analysis.md') // 지우기 전 원문에서 먼저
      if (!reasons.length) {
        const red = lib.redactFragments(
          analysis,
          [...sfacts.rawMessages, sfacts.message],
          makeKnown({ facts: sfacts, grep: prep.grep })
        )
        analysis = red.text
        if (red.count) log(`분석 원문 조각 ${red.count}곳 생략`)
      }
      reasons.push(
        ...(await scanTexts({
          deps,
          issueDir: root,
          windows,
          facts: sfacts,
          grep: prep.grep,
          texts: { 'analysis.md': nb(analysis) },
        }))
      )
    }
    if (reasons.length) {
      log(`분석 검사 실패: ${reasons.join(', ')}`)
      throw new Fail(reasons[0])
    }
    // limited 는 호스트가 확신도 상한(mid)·자동 수정 불가를 강제한다(모델 출력과 무관)
    if (limited)
      return {
        ...parsed,
        conf: parsed.conf === 'high' ? 'mid' : parsed.conf,
        auto: 'no',
        analysis,
        basis: `근거 수준: 제한(${cls.reason})`,
      }
    return { ...parsed, analysis }
  } finally {
    if (proxy) await deps.docker(['kill', proxy]).catch(() => {})
    await killRun(deps, runId).catch(() => {})
    // 컨테이너가 만진 디렉터리는 호스트가 지우지 않는다 — 컨테이너로 비운 뒤 호스트가 만든 logs 만 지운다
    if (await cleanDir({ cfg, deps, runId, dir: root }))
      fs.rmSync(root, { recursive: true, force: true })
    else log(`정리 실패: ${root}`)
  }
}

const isMain = (() => {
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()

if (isMain) {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (e) {
    console.error(e.message)
    process.exit(2)
  }
  const cfg = { ...defaultConfig(), noWrite: args.noWrite }
  const deps = { ...realDeps(cfg, { noSlack: args.noSlack }), run: sh }
  deps.gitleaks.available =
    sh('gitleaks', ['version'], { stdio: 'ignore', timeout: 20_000 }).status === 0
  analyzeRun({ cfg, deps }).then(
    (r) => process.exit(r.exitCode),
    () => {
      console.error('실행 오류')
      process.exit(1)
    }
  )
}
