import {
  isTerminal,
  createHermesClient,
  HermesRejectedError,
  HermesUnreachableError,
} from './hermes-client.js'
import type { HermesClient, RunState as HermesRunState } from './hermes-client.js'
import { createMcpRelay, startRelay } from './relay.js'
import { createRunState } from './run-state.js'
import type { ActiveRun, RunState } from './run-state.js'
import { createWorkdeckClient, WorkdeckHttpError } from './workdeck-client.js'
import type { TurnResult, WorkdeckClient } from './workdeck-client.js'

const MAX_TEXT = 40_000 // result 라우트 한도
const MAX_ERROR = 2_000
const SUBMIT_ATTEMPTS = 3
const DEFAULT_RUN_MS = 20 * 60_000 // RUNNING_TTL_MS.hermes 와 같은 값. deadlineAt 이 깨졌을 때 대체.

export interface Config {
  workdeckApiUrl: string
  connectorToken: string
  hermesApiUrl: string
  hermesApiKey: string
  relayPort: number
  relaySecret: string
  workerId: string
  stateDir: string
  protectionBypass?: string
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const need = (k: string) => {
    const v = env[k]
    if (!v) throw new Error(`${k} 가 필요합니다`)
    return v
  }
  const relaySecret = need('RELAY_SECRET')
  if (Buffer.byteLength(relaySecret) < 32)
    throw new Error('RELAY_SECRET 은 32바이트 이상이어야 합니다')
  return {
    workdeckApiUrl: need('WORKDECK_API_URL').replace(/\/$/, ''),
    connectorToken: need('HERMES_CONNECTOR_TOKEN'),
    hermesApiUrl: (env.HERMES_API_URL ?? 'http://127.0.0.1:8642').replace(/\/$/, ''),
    hermesApiKey: need('HERMES_API_KEY'),
    relayPort: Number(env.RELAY_PORT ?? 18765),
    relaySecret,
    workerId: need('HERMES_CONNECTOR_WORKER_ID'),
    stateDir: env.STATE_DIR ?? '/state',
    protectionBypass: env.WORKDECK_PROTECTION_BYPASS || undefined,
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

/**
 * 남은 기록 처리. 종료가 확인돼야만 지운다.
 * true = 정리 끝, false = run 이 아직 끝나지 않음(claim 하지 않고 다음 턴에 다시 본다).
 */
async function recover(d: Deps, rec: ActiveRun): Promise<boolean> {
  let runId = rec.runId
  if (!runId) {
    // run_id 를 모른다. 같은 키·같은 본문으로 재전송하면 Hermes 가 같은 run 을 돌려준다.
    // ponytail: 원래 요청이 Hermes 에 닿지 않았거나 예약이 만료(24시간)됐다면 새 run 이 생긴다.
    // 자격·도구가 없어 무해하고 토큰만 쓴다. 곧바로 stop 한다.
    try {
      runId = await d.hermes.start({ ...rec.start, idempotencyKey: rec.idempotencyKey })
    } catch (e) {
      if (!(e instanceof HermesRejectedError)) throw e
      // 거절됨 = run 이 만들어지지 않았다.
      await submit(d, rec.turnId, { ok: false, error: 'hermes rejected the request' })
      d.state.clear()
      return true
    }
    d.state.write({ ...rec, runId })
  }
  let st = await d.hermes.status(runId)
  if (isTerminal(st.state) && st.state !== 'completed') {
    await d.sleep(d.graceMs)
    st = await d.hermes.status(runId)
  }
  if (!isTerminal(st.state)) {
    await d.hermes.stop(runId)
    d.log(`남은 run 종료 대기: turn=${rec.turnId} run=${runId}`)
    return false
  }
  // 자격이 사라진 뒤라 결과는 믿지 않고 실패로 닫는다.
  await submit(d, rec.turnId, { ok: false, error: 'connector could not resume this turn' })
  d.state.clear()
  return true
}

/** 종료 상태까지 폴링한다. deadline 이 지나면 stop 을 요청하고 종료가 확인될 때까지 계속 본다. */
async function waitForRun(d: Deps, runId: string, deadlineMs: number) {
  let stopped = false
  let graced = false
  let fails = 0
  for (;;) {
    let st: Awaited<ReturnType<HermesClient['status']>> | undefined
    try {
      st = await d.hermes.status(runId)
      fails = 0
    } catch (e) {
      if (!(e instanceof HermesUnreachableError)) throw e
      if (++fails >= d.maxHermesFailures) throw new HermesUnreachableError(e.message, true)
    }
    if (st && isTerminal(st.state)) {
      if (st.state === 'completed' || graced) return { ...st, timedOut: stopped }
      // 중단·실패 상태가 에이전트 작업이 실제로 끝난 뒤에 기록되는지 확신할 수 없어 한 번 더 본다.
      graced = true
      await d.sleep(d.graceMs)
      continue
    }
    graced = false
    if (st && !stopped && d.now() >= deadlineMs) {
      await d.hermes.stop(runId)
      stopped = true
    }
    await d.sleep(d.pollMs)
  }
}

const toResult = (r: {
  state: HermesRunState
  output?: string
  error?: string
  timedOut: boolean
}): TurnResult => {
  if (r.timedOut) return { ok: false, error: 'deadline exceeded' }
  if (r.state !== 'completed') return { ok: false, error: (r.error || r.state).slice(0, MAX_ERROR) }
  const text = (r.output ?? '').trim()
  return text ? { ok: true, text: text.slice(0, MAX_TEXT) } : { ok: false, error: 'empty output' }
}

/** 작업 하나를 받아 끝까지 처리한다. 'worked' | 'idle'(작업 없음) | 'blocked'(남은 run 종료 대기). */
export async function runOnce(d: Deps): Promise<'worked' | 'idle' | 'blocked'> {
  const left = d.state.read()
  if (left) return (await recover(d, left)) ? 'worked' : 'blocked'

  await d.hermes.ping()
  const turn = await d.workdeck.claim(d.workerId)
  if (!turn) return 'idle'

  let images: Array<{ mediaType: string; base64: string }>
  try {
    images = await Promise.all(turn.files.map((f) => d.workdeck.file(turn.id, f.id)))
  } catch (e) {
    d.log(`첨부 내려받기 실패: turn=${turn.id} ${e instanceof Error ? e.message : e}`)
    await submit(d, turn.id, { ok: false, error: 'attachment download failed' })
    return 'worked'
  }

  d.log(`작업 시작: turn=${turn.id} session=${turn.sessionKey}`)
  const deadlineMs = Number.isFinite(Date.parse(turn.deadlineAt))
    ? Date.parse(turn.deadlineAt)
    : d.now() + DEFAULT_RUN_MS
  const start = { sessionId: `turn:${turn.id}`, prompt: turn.prompt, images }
  const rec: ActiveRun = { turnId: turn.id, idempotencyKey: turn.id, runId: null, start }
  d.state.write(rec) // start 요청 전에 먼저 — 응답을 잃거나 죽어도 기록이 남는다.
  let result: TurnResult
  d.setActive(turn.credential)
  try {
    let runId: string
    try {
      runId = await d.hermes.start({ ...start, idempotencyKey: turn.id })
    } catch (e) {
      if (!(e instanceof HermesRejectedError)) throw e
      // 거절됨 = run 이 만들어지지 않았다. 닫고 다음 작업으로 간다.
      await submit(d, turn.id, { ok: false, error: 'hermes rejected the request' })
      d.state.clear()
      return 'worked'
    }
    d.state.write({ ...rec, runId })
    result = toResult(await waitForRun(d, runId, deadlineMs))
  } finally {
    d.setActive(null)
  }
  await submit(d, turn.id, result)
  d.state.clear() // waitForRun 이 종료를 확인한 뒤에만 여기에 온다.
  return 'worked'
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
  await startRelay(relay, cfg.relayPort)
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
    log,
  }
  let code = 0
  await runLoop(deps, {
    stopped: () => stop,
    sleep: deps.sleep,
    exit: (c) => (code = c),
    idleMs: 3000,
  })
  relay.close()
  process.exit(code)
}

// 테스트에서 import 할 때는 실행하지 않는다.
if (process.argv[1]?.endsWith('hermes-connector/index.ts')) {
  main().catch((e) => {
    console.error('[hermes-connector] 시작 실패:', e instanceof Error ? e.message : e)
    process.exit(1)
  })
}
