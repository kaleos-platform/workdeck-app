// Hermes api_server(`gateway/platforms/api_server_runs.py`) 클라이언트.
const TIMEOUT_MS = 15_000

/** 네트워크 수준 실패(연결 거부·타임아웃). HTTP 오류 응답은 일반 Error 로 구분한다. */
export class HermesUnreachableError extends Error {
  constructor(
    message: string,
    /** true 면 재시도 한도를 이미 넘긴 것 — 호출 쪽이 바로 종료한다. */
    readonly exhausted = false
  ) {
    super(message)
    this.name = 'HermesUnreachableError'
  }
}

/** status 가 404 — Hermes 에 이 run 의 소유 기록이 없다(재시작 뒤 사라졌거나 모르는 id). 종료 여부는 알 수 없다. */
export class HermesRunNotFoundError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HermesRunNotFoundError'
  }
}

/** start 가 400·413·422 로 거절됨 — run 이 만들어지지 않았다고 확정할 수 있다. */
export class HermesRejectedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HermesRejectedError'
  }
}

export interface StartInput {
  sessionId: string
  idempotencyKey: string
  prompt: string
  images: Array<{ mediaType: string; base64: string }>
}
export type RunState = 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
/** `waiting_for_approval` 상태의 승인 요청. request_id 는 Hermes 가 요청마다 붙이는 uuid4 hex(없으면 undefined). */
export interface HermesApproval {
  requestId?: string
  command: string
  description: string
}
export const isTerminal = (s: RunState) => s !== 'running'

export interface HermesClient {
  ping(): Promise<void>
  /** 같은 키·같은 입력이면 Hermes 가 기존 run_id 를 돌려준다(replay). */
  start(i: StartInput): Promise<string>
  status(runId: string): Promise<{
    state: RunState
    output?: string
    error?: string
    /** status 가 waiting_for_approval 일 때만. state 는 계속 running 으로 본다. */
    approval?: HermesApproval
  }>
  /** 'not_pending' = 409(approval_not_active·approval_not_pending): 이미 시간 초과·처리돼 적용되지 않았다. */
  approve(runId: string, choice: 'once' | 'deny', requestId: string): Promise<'ok' | 'not_pending'>
  /** 'not_active' = 409(run_not_active)·404: 이 프로세스에서 활성이 아님(재시작·이미 종료). */
  stop(runId: string): Promise<'stopped' | 'not_active'>
}

const TERMINAL = new Set<string>(['completed', 'failed', 'cancelled', 'interrupted'])

export function createHermesClient(o: {
  baseUrl: string
  apiKey: string
  fetchImpl?: typeof fetch
}): HermesClient {
  const f = o.fetchImpl ?? fetch
  const call = async (path: string, init: RequestInit = {}): Promise<Response> => {
    let res: Response
    try {
      res = await f(o.baseUrl + path, {
        ...init,
        headers: { Authorization: `Bearer ${o.apiKey}`, ...(init.headers as object) },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch (e) {
      throw new HermesUnreachableError(e instanceof Error ? e.message : 'fetch failed')
    }
    // 5xx 는 연결 실패와 같이 센다(계속 이러면 연결기를 재시작해 상태를 다시 맞춘다).
    if (res.status >= 500) throw new HermesUnreachableError(`hermes ${res.status}`)
    return res
  }
  return {
    async ping() {
      const res = await call('/health')
      // /health 는 api_server.py 에 있다. 키 불일치 같은 4xx 도 조용히 멈추지 않게 같은 실패로 센다.
      if (!res.ok) throw new HermesUnreachableError(`hermes health ${res.status}`)
    },
    async start(i) {
      const input =
        i.images.length === 0
          ? i.prompt
          : [
              {
                role: 'user',
                content: [
                  { type: 'text', text: i.prompt },
                  ...i.images.map((m) => ({
                    type: 'image_url',
                    image_url: { url: `data:${m.mediaType};base64,${m.base64}` },
                  })),
                ],
              },
            ]
      const res = await call('/v1/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': i.idempotencyKey },
        body: JSON.stringify({ input, session_id: i.sessionId }),
      })
      if ([400, 413, 422].includes(res.status))
        throw new HermesRejectedError(`hermes start ${res.status}`)
      if (!res.ok) throw new Error(`hermes start ${res.status}`)
      const body = (await res.json()) as { run_id?: unknown }
      if (typeof body.run_id !== 'string') throw new Error('hermes start: run_id 없음')
      return body.run_id
    },
    async status(runId) {
      const res = await call(`/v1/runs/${encodeURIComponent(runId)}`)
      if (res.status === 404) throw new HermesRunNotFoundError('hermes status 404')
      if (!res.ok) throw new Error(`hermes status ${res.status}`)
      const b = (await res.json()) as {
        status?: string
        output?: unknown
        error?: unknown
        approval?: { request_id?: unknown; command?: unknown; description?: unknown } | null
      }
      // 모르는 상태는 진행 중으로 본다(닫힘: 종료를 확인하기 전에는 다음 작업을 받지 않는다).
      const state = (TERMINAL.has(b.status ?? '') ? b.status : 'running') as RunState
      return {
        state,
        output: typeof b.output === 'string' ? b.output : undefined,
        error: typeof b.error === 'string' ? b.error : undefined,
        approval:
          b.status === 'waiting_for_approval' && b.approval && typeof b.approval === 'object'
            ? {
                requestId:
                  typeof b.approval.request_id === 'string' ? b.approval.request_id : undefined,
                command: typeof b.approval.command === 'string' ? b.approval.command : '',
                description:
                  typeof b.approval.description === 'string' ? b.approval.description : '',
              }
            : undefined,
      }
    },
    async approve(runId, choice, requestId) {
      const res = await call(`/v1/runs/${encodeURIComponent(runId)}/approval`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ choice, request_id: requestId }),
      })
      if (res.status === 409) return 'not_pending'
      if (!res.ok) throw new Error(`hermes approval ${res.status}`)
      return 'ok'
    },
    async stop(runId) {
      const res = await call(`/v1/runs/${encodeURIComponent(runId)}/stop`, { method: 'POST' })
      // 409(run_not_active)·404(소유 기록 없음): 이 프로세스에서 활성이 아님 — 호출 쪽이 종료로 본다.
      if (res.status === 409 || res.status === 404) return 'not_active'
      if (!res.ok) throw new Error(`hermes stop ${res.status}`)
      return 'stopped'
    },
  }
}
