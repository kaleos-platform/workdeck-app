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

export interface StartInput {
  sessionId: string
  idempotencyKey: string
  prompt: string
  images: Array<{ mediaType: string; base64: string }>
}
export type RunState = 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
export const isTerminal = (s: RunState) => s !== 'running'

export interface HermesClient {
  ping(): Promise<void>
  /** 같은 키·같은 입력이면 Hermes 가 기존 run_id 를 돌려준다(replay). */
  start(i: StartInput): Promise<string>
  status(runId: string): Promise<{ state: RunState; output?: string; error?: string }>
  stop(runId: string): Promise<void>
}

const TERMINAL = new Set<string>(['completed', 'failed', 'cancelled', 'interrupted'])

export function createHermesClient(o: {
  baseUrl: string
  apiKey: string
  fetchImpl?: typeof fetch
}): HermesClient {
  const f = o.fetchImpl ?? fetch
  const call = async (path: string, init: RequestInit = {}): Promise<Response> => {
    try {
      return await f(o.baseUrl + path, {
        ...init,
        headers: { Authorization: `Bearer ${o.apiKey}`, ...(init.headers as object) },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch (e) {
      throw new HermesUnreachableError(e instanceof Error ? e.message : 'fetch failed')
    }
  }
  return {
    async ping() {
      const res = await call('/health')
      if (!res.ok) throw new Error(`hermes health ${res.status}`)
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
      if (!res.ok) throw new Error(`hermes start ${res.status}`)
      const body = (await res.json()) as { run_id?: unknown }
      if (typeof body.run_id !== 'string') throw new Error('hermes start: run_id 없음')
      return body.run_id
    },
    async status(runId) {
      const res = await call(`/v1/runs/${encodeURIComponent(runId)}`)
      if (!res.ok) throw new Error(`hermes status ${res.status}`)
      const b = (await res.json()) as { status?: string; output?: unknown; error?: unknown }
      // 모르는 상태는 진행 중으로 본다(닫힘: 종료를 확인하기 전에는 다음 작업을 받지 않는다).
      const state = (TERMINAL.has(b.status ?? '') ? b.status : 'running') as RunState
      return {
        state,
        output: typeof b.output === 'string' ? b.output : undefined,
        error: typeof b.error === 'string' ? b.error : undefined,
      }
    },
    async stop(runId) {
      const res = await call(`/v1/runs/${encodeURIComponent(runId)}/stop`, { method: 'POST' })
      // 409: 이 프로세스에서 활성이 아님 — 상태 조회가 종료 여부를 알려 준다.
      if (!res.ok && res.status !== 409) throw new Error(`hermes stop ${res.status}`)
    },
  }
}
