import {
  isTerminal,
  createHermesClient,
  HermesRejectedError,
  HermesRunNotFoundError,
  HermesUnreachableError,
} from './hermes-client.js'
import type { HermesClient, RunState as HermesRunState } from './hermes-client.js'
import { createMcpRelay, startRelay } from './relay.js'
import { createRunState } from './run-state.js'
import type { ActiveRun, RunState } from './run-state.js'
import { createWorkdeckClient, WorkdeckHttpError } from './workdeck-client.js'
import type { TurnResult, WorkdeckClient } from './workdeck-client.js'

// 서버 approval 라우트의 request_id 형식과 같다.
const APPROVAL_KEY_RE = /^[a-f0-9]{16,64}$/
const MAX_TEXT = 40_000 // result 라우트 한도
const MAX_ERROR = 2_000
const SUBMIT_ATTEMPTS = 3
const RUN_ENDED_ATTEMPTS = 3
const TURN_CHECK_FAILS = 3 // 턴 상태 연속 실패 허용 횟수 — 넘으면 확인 불가로 멈춘다
const BLOCKED_LOG_MS = 30 * 60_000
const STOP_WAIT_LOG_MS = 5 * 60_000
const DEFAULT_RUN_MS = 20 * 60_000 // RUNNING_TTL_MS.hermes 와 같은 값. deadlineAt 이 깨졌을 때 대체.

export interface Config {
  workdeckApiUrl: string
  connectorToken: string
  hermesApiUrl: string
  hermesApiKey: string
  relayPort: number
  relaySecret: string
  /** RELAY_DISABLED=1 — 도구 있는 운영 Hermes 용. 중계를 열지 않는다. */
  relayDisabled: boolean
  workerId: string
  stateDir: string
  protectionBypass?: string
  /** APPROVAL_RELAY=1 — trusted 연결기만. Hermes 명령 승인 요청을 Workdeck 카드 버튼으로 중계한다. */
  approvalRelay: boolean
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const need = (k: string) => {
    const v = env[k]
    if (!v) throw new Error(`${k} 가 필요합니다`)
    return v
  }
  const relayDisabled = env.RELAY_DISABLED === '1'
  const relaySecret = relayDisabled ? (env.RELAY_SECRET ?? '') : need('RELAY_SECRET')
  if (!relayDisabled && Buffer.byteLength(relaySecret) < 32)
    throw new Error('RELAY_SECRET 은 32바이트 이상이어야 합니다')
  return {
    workdeckApiUrl: need('WORKDECK_API_URL').replace(/\/$/, ''),
    connectorToken: need('HERMES_CONNECTOR_TOKEN'),
    hermesApiUrl: (env.HERMES_API_URL ?? 'http://127.0.0.1:8642').replace(/\/$/, ''),
    hermesApiKey: need('HERMES_API_KEY'),
    relayPort: Number(env.RELAY_PORT ?? 18765),
    relaySecret,
    relayDisabled,
    workerId: need('HERMES_CONNECTOR_WORKER_ID'),
    stateDir: env.STATE_DIR ?? '/state',
    protectionBypass: env.WORKDECK_PROTECTION_BYPASS || undefined,
    approvalRelay: env.APPROVAL_RELAY === '1',
  }
}

export interface Deps {
  workdeck: WorkdeckClient
  hermes: HermesClient
  state: RunState
  /** 중계가 쓸 작업 자격. null 이면 중계는 409. */
  setActive: (credential: string | null) => void
  workerId: string
  sleep: (ms: number) => Promise<void>
  now: () => number
  pollMs: number
  /** 중단·실패로 끝난 run 이 정말 정리됐는지 다시 보기 전에 기다리는 시간. */
  graceMs: number
  /** Hermes 에 연속으로 닿지 않을 때 포기하는 횟수. */
  maxHermesFailures: number
  /** run 이 도는 동안 서버 턴 상태를 확인하는 간격. */
  turnCheckMs: number
  /** uncertain 으로 칸을 막아 둔 시각(마지막 안내 로그 시각). 연결기 재시작 시 사라진다 — 서버 크론 알림이 본 경보다. */
  blockedLogAt?: number
  /** Hermes 명령 승인 중계(APPROVAL_RELAY=1). 없으면 승인 요청을 보고도 아무것도 하지 않는다(Hermes 시간 초과 거부). */
  approvalRelay?: boolean
  log: (msg: string) => void
}

async function submit(d: Deps, turnId: string, body: TurnResult): Promise<void> {
  for (let i = 1; i <= SUBMIT_ATTEMPTS; i++) {
    try {
      return await d.workdeck.submit(turnId, body)
    } catch (e) {
      d.log(
        `submit 실패(${i}/${SUBMIT_ATTEMPTS}): turn=${turnId} ${e instanceof Error ? e.message : e}`
      )
      // 4xx 는 같은 본문으로 다시 보내도 같다. 네트워크·5xx 만 재시도한다.
      if (e instanceof WorkdeckHttpError && e.status < 500) return
      if (i < SUBMIT_ATTEMPTS) await d.sleep(1000 * i)
    }
  }
  // 제출 못 해도 작업은 Workdeck 의 기한 정리(reapExpired)가 닫는다.
}

/** 서버 턴 상태를 최대 TURN_CHECK_FAILS 번 시도해 읽는다. 끝내 못 읽으면 null(확인 불가). */
async function turnStatusOf(d: Deps, turnId: string): Promise<string | null> {
  for (let i = 1; i <= TURN_CHECK_FAILS; i++) {
    try {
      return await d.workdeck.turnStatus(turnId)
    } catch (e) {
      d.log(
        `턴 상태 확인 실패(${i}/${TURN_CHECK_FAILS}): turn=${turnId} ${e instanceof Error ? e.message : e}`
      )
      if (i < TURN_CHECK_FAILS) await d.sleep(d.pollMs)
    }
  }
  return null
}

/**
 * 미보고 승인 적용 결과를 1회 보낸다. 성공하거나 영구 거절(400·403·404)이면 기록에서 지운다.
 * true = 더 보낼 것 없음, false = 5xx·네트워크 오류로 남음(다음 poll·다음 턴에 다시).
 */
async function flushApprovalReport(d: Deps, h: { rec: ActiveRun }): Promise<boolean> {
  const r = h.rec.approvalReport
  if (!r) return true
  try {
    await d.workdeck.reportApproval(h.rec.turnId, { event: 'resolved', ...r })
  } catch (e) {
    const permanent = e instanceof WorkdeckHttpError && [400, 403, 404].includes(e.status)
    d.log(
      `승인 결과 보고 실패: turn=${h.rec.turnId} ${e instanceof Error ? e.message : e}${permanent ? ' — 영구 거절, 기록을 버린다' : ''}`
    )
    if (!permanent) return false
  }
  h.rec = { ...h.rec }
  delete h.rec.approvalReport
  d.state.write(h.rec)
  return true
}

/**
 * run 종료를 서버에 알려 실행 칸을 비운다(재시도). 성공해야만 로컬 기록을 지운다.
 * 끝내 실패하면 endPending 으로 기록을 남기고 false — 다음 턴에 이것만 다시 보내며 claim 하지 않는다.
 */
async function finishRun(d: Deps, rec0: ActiveRun, uncertain: boolean): Promise<boolean> {
  // 미보고 승인 결과가 있으면 먼저 보낸다. 못 보내면 state 를 지우지 않고 endPending 처럼 다음 claim 을 막는다.
  const h = { rec: rec0 }
  if (!(await flushApprovalReport(d, h))) {
    d.state.write({ ...h.rec, endPending: { uncertain } })
    return false
  }
  const rec = h.rec
  for (let i = 1; i <= RUN_ENDED_ATTEMPTS; i++) {
    try {
      await d.workdeck.runEnded(rec.turnId, { uncertain })
      d.state.clear()
      if (uncertain) {
        d.blockedLogAt = d.now()
        d.log(
          `칸 막힘: turn=${rec.turnId} runId 를 잃어 서버가 이 칸을 막았습니다. scripts/agent-lane.ts 로 확인·해제하세요.`
        )
      }
      return true
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      // 4xx(토큰 폐기·모드 불일치 등)는 재시도로 풀리지 않는다 — 사람이 봐야 한다.
      const human = e instanceof WorkdeckHttpError && e.status >= 400 && e.status < 500
      d.log(
        `run-ended 실패(${i}/${RUN_ENDED_ATTEMPTS}): turn=${rec.turnId} ${msg}${human ? ' — 사람 확인 필요(토큰 폐기·등급 불일치 등)' : ''}`
      )
      if (i < RUN_ENDED_ATTEMPTS) await d.sleep(1000 * i)
    }
  }
  d.state.write({ ...rec, endPending: { uncertain } })
  return false
}

/** run 을 만들지 않은 경로(첨부 실패·시작 전 취소 등)의 기록 — run-ended 재시도용 최소 기록. */
const bare = (turnId: string): ActiveRun => ({
  turnId,
  idempotencyKey: turnId,
  runId: null,
  start: { sessionId: `turn:${turnId}`, prompt: '', images: [] },
})

/**
 * 남은 기록 처리. 종료가 확인되고 서버 칸을 비운 뒤에만 지운다.
 * true = 정리 끝, false = 아직(claim 하지 않고 다음 턴에 다시 본다).
 */
async function recover(d: Deps, rec0: ActiveRun): Promise<boolean> {
  let rec = rec0
  // approve 를 부른 뒤 죽었다 — 적용 여부를 모르니 다시 부르지 않고 unknown 으로 보고한다.
  if (rec.approvalPending && !rec.approvalReport) {
    const { approvalPending, ...rest } = rec
    rec = { ...rest, approvalReport: { key: approvalPending.key, outcome: 'unknown' } }
    d.state.write(rec)
  }
  if (rec.approvalReport && !rec.endPending) {
    const h = { rec }
    if (!(await flushApprovalReport(d, h))) return false
    rec = h.rec
  }
  // run 은 이미 끝났고 칸 해제만 남은 경우.
  if (rec.endPending) return finishRun(d, rec, rec.endPending.uncertain)
  // claim 직후·start 전에 멈춘 기록 — start 를 보낸 적이 없어 run 이 없다.
  if (rec.phase === 'pre-start') {
    await submit(d, rec.turnId, { ok: false, error: 'connector restarted before start' })
    return finishRun(d, rec, false)
  }
  const runId = rec.runId
  if (!runId) {
    // run_id 를 모른다 — 새 run 을 만들지 않는다(도구 있는 Hermes 에서는 같은 키 재전송도 새 run 이 될 수 있다).
    // 실패로 닫고 서버가 이 칸을 막게 한다(uncertain). 관리자가 Hermes 쪽을 확인한 뒤 해제한다.
    await submit(d, rec.turnId, { ok: false, error: 'connector lost the run id' })
    return finishRun(d, rec, true)
  }
  // 404 = Hermes 에 소유 기록이 없다(재시작 등). 내구 멱등 기록이 'running' 을 말해도 run 은 사라졌을 수 있다.
  const statusOrNull = () =>
    d.hermes.status(runId).catch((e) => {
      if (e instanceof HermesRunNotFoundError) return null
      throw e
    })
  let st = await statusOrNull()
  if (st && isTerminal(st.state) && st.state !== 'completed') {
    await d.sleep(d.graceMs)
    st = await statusOrNull()
  }
  if (!st || !isTerminal(st.state)) {
    // stop 의 409(run_not_active)·404 는 run 이 이 프로세스에 없다는 뜻 — 종료로 본다.
    if ((await d.hermes.stop(runId)) === 'stopped') {
      if (st) {
        d.log(`남은 run 종료 대기: turn=${rec.turnId} run=${runId}`)
        return false
      }
      // 상태는 모르는데(404) stop 은 받아들여졌다 — 종료를 확정할 수 없으니 칸을 uncertain 으로 막는다.
      await submit(d, rec.turnId, { ok: false, error: 'connector could not confirm run end' })
      return finishRun(d, rec, true)
    }
  }
  // 자격이 사라진 뒤라 결과는 믿지 않고 실패로 닫는다.
  await submit(d, rec.turnId, { ok: false, error: 'connector could not resume this turn' })
  return finishRun(d, rec, false)
}

interface WaitResult {
  state: HermesRunState
  output?: string
  error?: string
  /** 기한이 지나 stop 했다. */
  timedOut: boolean
  /** 서버가 턴을 닫았다(취소·기한 만료) — 결과를 제출하지 않는다. */
  closed: boolean
  /** 서버 턴 상태를 확인하지 못해 멈췄다 — 실패로 제출한다. */
  unverifiable: boolean
}

/**
 * 종료 상태까지 폴링한다. Hermes 상태는 매 폴링, 서버 턴 상태는 turnCheckMs 마다(첫 확인은 바로) 본다.
 * 기한 초과·턴이 RUNNING 아님·턴 상태 연속 실패면 stop 하고 종료가 확인될 때까지 계속 본다.
 * 완료를 관측하면 결과를 믿기 전에 턴 상태를 한 번 더 본다(취소와의 경쟁).
 */
async function waitForRun(
  d: Deps,
  runId: string,
  turnId: string,
  deadlineMs: number,
  h: { rec: ActiveRun }
): Promise<WaitResult> {
  let stopped = false
  let timedOut = false
  let closed = false
  let unverifiable = false
  let graced = false
  let fails = 0
  let turnFails = 0
  let lastTurnCheck = Number.NEGATIVE_INFINITY
  let stoppedAt = 0
  let lastWaitLog = 0
  // 승인 중계 상태(이 run 안에서만). activeKey = 서버에 requested 를 알린 현재 승인, handled = approve 를 이미 시도한 key.
  let activeKey: string | null = null
  const handled = new Set<string>()
  const skipped = new Set<string>()
  const save = (patch: Partial<ActiveRun>) => {
    h.rec = { ...h.rec, ...patch }
    d.state.write(h.rec)
  }
  const relayApproval = async (
    approval: { requestId?: string; command: string; description: string } | undefined
  ) => {
    const hk =
      approval?.requestId && APPROVAL_KEY_RE.test(approval.requestId) ? approval.requestId : null
    if (approval && !hk && !skipped.has('')) {
      skipped.add('')
      d.log(
        `승인 요청에 request_id 가 없거나 형식이 틀려 중계하지 않는다(Hermes 시간 초과 거부): turn=${turnId}`
      )
    }
    // 이전 승인이 결정 없이 끝났다 — 시간 초과. 새 요청을 알리기 전에 이전 결과부터 확정한다.
    if (activeKey && activeKey !== hk) {
      if (!handled.has(activeKey)) save({ approvalReport: { key: activeKey, outcome: 'expired' } })
      activeKey = null
    }
    if (!(await flushApprovalReport(d, h))) return
    if (!approval || !hk || stopped) return
    if (activeKey !== hk && !skipped.has(hk)) {
      try {
        const r = await d.workdeck.reportApproval(turnId, {
          event: 'requested',
          key: hk,
          description: approval.description,
          command: approval.command,
        })
        if (r.relay) activeKey = hk
        else {
          skipped.add(hk)
          d.log(`서버가 승인 중계를 거절했다(카드 없음 등): turn=${turnId}`)
        }
      } catch (e) {
        const permanent = e instanceof WorkdeckHttpError && [400, 403, 404, 409].includes(e.status)
        if (permanent) skipped.add(hk) // 명령이 너무 길거나 칸이 맞지 않음 — Hermes 시간 초과 거부로 둔다.
        d.log(
          `승인 요청 보고 실패: turn=${turnId} ${e instanceof Error ? e.message : e}${permanent ? ' — 중계 포기' : ''}`
        )
      }
      return
    }
    if (activeKey !== hk || handled.has(hk)) return
    let seen: Awaited<ReturnType<WorkdeckClient['turnApproval']>>
    try {
      seen = await d.workdeck.turnApproval(turnId)
    } catch (e) {
      d.log(`승인 결정 확인 실패: turn=${turnId} ${e instanceof Error ? e.message : e}`)
      return
    }
    if (!seen || seen.key !== hk || !seen.decision) return
    // approve 직전에 턴이 아직 RUNNING 인지 한 번 더 본다(취소·만료된 턴의 승인을 적용하지 않는다).
    if ((await turnStatusOf(d, turnId)) !== 'RUNNING') return
    handled.add(hk)
    save({ approvalPending: { key: hk, choice: seen.decision } }) // approve 전에 남긴다 — 죽으면 unknown 으로 보고.
    let outcome: 'applied' | 'not_pending' | 'unknown'
    try {
      outcome =
        (await d.hermes.approve(runId, seen.decision, hk)) === 'ok' ? 'applied' : 'not_pending'
    } catch (e) {
      outcome = 'unknown'
      d.log(`approve 결과를 알 수 없다: turn=${turnId} ${e instanceof Error ? e.message : e}`)
    }
    h.rec = { ...h.rec, approvalReport: { key: hk, outcome } }
    delete h.rec.approvalPending
    d.state.write(h.rec)
    await flushApprovalReport(d, h)
  }
  const stop = async () => {
    if (stopped) return
    await d.hermes.stop(runId)
    stopped = true
    stoppedAt = lastWaitLog = d.now()
  }
  const out = (st: { state: HermesRunState; output?: string; error?: string }): WaitResult => ({
    ...st,
    timedOut,
    closed,
    unverifiable,
  })
  for (;;) {
    if (stopped && d.now() - lastWaitLog >= STOP_WAIT_LOG_MS) {
      lastWaitLog = d.now()
      d.log(
        `stop 후 종료 대기: turn=${turnId} run=${runId} ${Math.round((d.now() - stoppedAt) / 60_000)}분째`
      )
    }
    // 승인 대기 중에는 결정을 빨리 보도록 턴 상태 확인 간격을 줄인다.
    const checkMs = activeKey ? Math.min(d.turnCheckMs, 3000) : d.turnCheckMs
    if (!stopped && d.now() - lastTurnCheck >= checkMs) {
      lastTurnCheck = d.now()
      try {
        if ((await d.workdeck.turnStatus(turnId)) !== 'RUNNING') {
          closed = true
          await stop()
        } else turnFails = 0
      } catch (e) {
        d.log(`턴 상태 확인 실패: turn=${turnId} ${e instanceof Error ? e.message : e}`)
        if (++turnFails >= TURN_CHECK_FAILS) {
          unverifiable = true
          await stop()
        }
      }
    }
    let st: Awaited<ReturnType<HermesClient['status']>> | undefined
    try {
      st = await d.hermes.status(runId)
      fails = 0
    } catch (e) {
      if (!(e instanceof HermesUnreachableError)) throw e
      if (++fails >= d.maxHermesFailures) throw new HermesUnreachableError(e.message, true)
    }
    if (st && isTerminal(st.state)) {
      if (st.state === 'completed' || graced) {
        // 결정 없이 끝난 승인은 expired 로, 못 보낸 결과는 한 번 더 보내 본다(남으면 finishRun 이 이어받는다).
        if (d.approvalRelay) await relayApproval(undefined)
        if (!stopped) {
          // 완료 관측 직후 취소와 경쟁할 수 있다 — 제출 전에 한 번 더 확인한다.
          const cur = await turnStatusOf(d, turnId)
          if (cur === null) unverifiable = true
          else if (cur !== 'RUNNING') closed = true
        }
        return out(st)
      }
      // 중단·실패 상태가 에이전트 작업이 실제로 끝난 뒤에 기록되는지 확신할 수 없어 한 번 더 본다.
      graced = true
      await d.sleep(d.graceMs)
      continue
    }
    graced = false
    if (st && d.approvalRelay) await relayApproval(st.approval)
    if (st && !stopped && d.now() >= deadlineMs) {
      timedOut = true
      await stop()
    }
    await d.sleep(d.pollMs)
  }
}

const toResult = (r: WaitResult): TurnResult => {
  if (r.unverifiable) return { ok: false, error: 'turn state unverifiable' }
  if (r.timedOut) return { ok: false, error: 'deadline exceeded' }
  if (r.state !== 'completed') return { ok: false, error: (r.error || r.state).slice(0, MAX_ERROR) }
  const text = (r.output ?? '').trim()
  return text ? { ok: true, text: text.slice(0, MAX_TEXT) } : { ok: false, error: 'empty output' }
}

/** 작업 하나를 받아 끝까지 처리한다. 'worked' | 'idle'(작업 없음) | 'blocked'(남은 run 종료 대기·칸 해제 대기). */
export async function runOnce(d: Deps): Promise<'worked' | 'idle' | 'blocked'> {
  const left = d.state.read()
  if (left) return (await recover(d, left)) ? 'worked' : 'blocked'

  await d.hermes.ping()
  const turn = await d.workdeck.claim(d.workerId)
  if (!turn) {
    if (d.blockedLogAt !== undefined && d.now() - d.blockedLogAt >= BLOCKED_LOG_MS) {
      d.blockedLogAt = d.now()
      d.log(
        '칸 막힘: 서버가 claim 을 주지 않습니다(uncertain 칸이면 scripts/agent-lane.ts 로 해제)'
      )
    }
    return 'idle'
  }
  // claim 직후 기록 — 이 뒤 start 전에 죽어도 복구가 "run 없음"으로 알고 칸을 해제한다.
  d.state.write({ ...bare(turn.id), phase: 'pre-start' })
  // 이 줄부터 서버 칸이 이 턴에 묶여 있다 — 끝낼 때는 항상 finishRun 으로 run-ended 를 알린다.
  const closeNoRun = async (error: string | null) => {
    if (error) await submit(d, turn.id, { ok: false, error })
    return (await finishRun(d, bare(turn.id), false)) ? 'worked' : 'blocked'
  }

  let images: Array<{ mediaType: string; base64: string }>
  try {
    images = await Promise.all(turn.files.map((f) => d.workdeck.file(turn.id, f.id)))
  } catch (e) {
    d.log(`첨부 내려받기 실패: turn=${turn.id} ${e instanceof Error ? e.message : e}`)
    return closeNoRun('attachment download failed')
  }

  // start 직전 확인: 그사이 취소·만료됐거나 상태를 알 수 없으면 run 을 시작하지 않는다.
  // 확인과 start 사이(수백 ms)의 취소는 막지 못한다 — start 직후 첫 상태 확인이 바로 stop 한다(README 참고).
  const before = await turnStatusOf(d, turn.id)
  if (before !== 'RUNNING') {
    d.log(`시작 전 턴 상태가 ${before ?? '확인 불가'}: turn=${turn.id} — run 을 시작하지 않는다`)
    return closeNoRun(before === null ? 'turn state unverifiable' : null)
  }

  d.log(`작업 시작: turn=${turn.id} session=${turn.sessionKey}`)
  const deadlineMs = Number.isFinite(Date.parse(turn.deadlineAt))
    ? Date.parse(turn.deadlineAt)
    : d.now() + DEFAULT_RUN_MS
  const start = { sessionId: `turn:${turn.id}`, prompt: turn.prompt, images }
  const rec: ActiveRun = { turnId: turn.id, idempotencyKey: turn.id, runId: null, start }
  d.state.write(rec) // start 요청 전에 먼저 — 응답을 잃거나 죽어도 기록이 남는다.
  const h = { rec }
  let result: TurnResult | null
  d.setActive(turn.credential)
  try {
    let runId: string
    try {
      runId = await d.hermes.start({ ...start, idempotencyKey: turn.id })
    } catch (e) {
      if (!(e instanceof HermesRejectedError)) throw e
      // 거절됨 = run 이 만들어지지 않았다. 닫고 다음 작업으로 간다.
      await submit(d, turn.id, { ok: false, error: 'hermes rejected the request' })
      return (await finishRun(d, rec, false)) ? 'worked' : 'blocked'
    }
    h.rec = { ...rec, runId }
    d.state.write(h.rec)
    const w = await waitForRun(d, runId, turn.id, deadlineMs, h)
    result = w.closed ? null : toResult(w) // 서버가 닫은 턴은 제출하지 않는다
  } finally {
    d.setActive(null)
  }
  if (result) await submit(d, turn.id, result)
  // waitForRun 이 종료를 확인한 뒤에만 여기에 온다. 미보고 승인 결과가 있으면 finishRun 이 먼저 보낸다.
  return (await finishRun(d, h.rec.approvalReport ? h.rec : rec, false)) ? 'worked' : 'blocked'
}

export interface LoopControl {
  stopped: () => boolean
  sleep: (ms: number) => Promise<void>
  exit: (code: number) => void
  idleMs: number
}

/** SIGTERM 으로 stopped() 가 true 가 되면 새 claim 없이 진행 중 작업만 마치고 끝난다. */
export async function runLoop(d: Deps, c: LoopControl): Promise<void> {
  let unreachable = 0
  while (!c.stopped()) {
    try {
      if ((await runOnce(d)) !== 'worked') await c.sleep(c.idleMs)
      unreachable = 0
    } catch (e) {
      d.log(`루프 오류: ${e instanceof Error ? e.message : e}`)
      // 메신저 Hermes 가 재생성돼 네임스페이스가 바뀌었다면 옛 네임스페이스에 남지 않고 재시작된다.
      if (
        e instanceof HermesUnreachableError &&
        (e.exhausted || ++unreachable >= d.maxHermesFailures)
      ) {
        c.exit(1)
        return
      }
      await c.sleep(c.idleMs)
    }
  }
}

async function main(): Promise<void> {
  const cfg = loadConfig(process.env)
  let active: { credential: string } | null = null
  const relay = createMcpRelay({
    upstreamOrigin: new URL(cfg.workdeckApiUrl).origin,
    secret: cfg.relaySecret,
    getActive: () => active,
    idleCredential: cfg.connectorToken,
    protectionBypass: cfg.protectionBypass,
  })
  // 도구 있는 운영 Hermes 는 중계를 쓰지 않는다(작업 자격을 Hermes 에 넘기지 않음).
  if (!cfg.relayDisabled) await startRelay(relay, cfg.relayPort)
  let stop = false
  // 첫 신호는 진행 중 작업을 마치고 종료(drain), 두 번째는 즉시 종료.
  const onSignal = () => {
    if (stop) process.exit(130)
    stop = true
  }
  process.on('SIGTERM', onSignal)
  process.on('SIGINT', onSignal)
  const log = (m: string) => console.log(`[hermes-connector] ${new Date().toISOString()} ${m}`)
  const deps: Deps = {
    workdeck: createWorkdeckClient({
      baseUrl: cfg.workdeckApiUrl,
      token: cfg.connectorToken,
      protectionBypass: cfg.protectionBypass,
    }),
    hermes: createHermesClient({ baseUrl: cfg.hermesApiUrl, apiKey: cfg.hermesApiKey }),
    state: createRunState(cfg.stateDir),
    setActive: (credential) => (active = credential ? { credential } : null),
    workerId: cfg.workerId,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: Date.now,
    pollMs: 3000,
    graceMs: 5000,
    maxHermesFailures: 10,
    turnCheckMs: 10_000,
    approvalRelay: cfg.approvalRelay,
    log,
  }
  let code = 0
  await runLoop(deps, {
    stopped: () => stop,
    sleep: deps.sleep,
    exit: (c) => (code = c),
    idleMs: 3000,
  })
  if (!cfg.relayDisabled) relay.close()
  process.exit(code)
}

// 테스트에서 import 할 때는 실행하지 않는다.
if (process.argv[1]?.endsWith('hermes-connector/index.ts')) {
  main().catch((e) => {
    console.error('[hermes-connector] 시작 실패:', e instanceof Error ? e.message : e)
    process.exit(1)
  })
}
