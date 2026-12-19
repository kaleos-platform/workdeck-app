// Workdeck `app/api/agent-turns/*` 클라이언트. 에이전트에 묶인 worker 토큰(`x-worker-api-key`)으로 인증한다.
const TIMEOUT_MS = 30_000

export class WorkdeckHttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
    this.name = 'WorkdeckHttpError'
  }
}

export interface ClaimedTurn {
  id: string
  workId: string
  /** 로그 상관용. Hermes 세션으로 쓰지 않는다(작업마다 새 세션). */
  sessionKey: string
  untrustedContext: boolean
  prompt: string
  files: Array<{ id: string; name: string; mimetype: string; size: number }>
  credential: string
  deadlineAt: string
}
export type TurnResult = { ok: true; text: string } | { ok: false; error: string }

export type ApprovalReport =
  | { event: 'requested'; key: string; description: string; command: string }
  | { event: 'resolved'; key: string; outcome: 'applied' | 'not_pending' | 'expired' | 'unknown' }

export interface WorkdeckClient {
  claim(workerId: string): Promise<ClaimedTurn | null>
  file(turnId: string, fileId: string): Promise<{ mediaType: string; base64: string }>
  submit(turnId: string, body: TurnResult): Promise<void>
  /** 서버 쪽 턴 상태(QUEUED|RUNNING|DONE|FAILED). 취소·기한 만료는 RUNNING 이 아니게 보인다. */
  turnStatus(turnId: string): Promise<string>
  /** 승인 요청(requested)·적용 결과(resolved) 보고. requested 는 relay=false 면 중계하지 않는다. 실패는 WorkdeckHttpError. */
  reportApproval(turnId: string, body: ApprovalReport): Promise<{ relay: boolean }>
  /** 서버가 기록한 승인 결정. 승인 요청이 없으면 null. */
  turnApproval(turnId: string): Promise<{ key: string; decision: 'once' | 'deny' | null } | null>
  /** Hermes run 종료 확인(또는 runId 를 잃어 알 수 없음 = uncertain)을 알려 실행 칸을 비운다. 멱등. */
  runEnded(turnId: string, opts: { uncertain: boolean }): Promise<void>
}

export function createWorkdeckClient(o: {
  baseUrl: string
  token: string
  /** Vercel 미리보기 SSO 우회 값. 없으면 헤더를 보내지 않는다. */
  protectionBypass?: string
  fetchImpl?: typeof fetch
}): WorkdeckClient {
  const f = o.fetchImpl ?? fetch
  const call = (path: string, init: RequestInit = {}) =>
    f(o.baseUrl + path, {
      ...init,
      headers: {
        ...(init.headers as object),
        'x-worker-api-key': o.token,
        ...(o.protectionBypass ? { 'x-vercel-protection-bypass': o.protectionBypass } : {}),
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  return {
    async claim(workerId) {
      const res = await call(`/api/agent-turns/claim?workerId=${encodeURIComponent(workerId)}`)
      if (!res.ok) throw new WorkdeckHttpError(res.status, `claim ${res.status}`)
      return ((await res.json()) as { turn: ClaimedTurn | null }).turn
    },
    async file(turnId, fileId) {
      const res = await call(
        `/api/agent-turns/${encodeURIComponent(turnId)}/files/${encodeURIComponent(fileId)}`
      )
      if (!res.ok) throw new WorkdeckHttpError(res.status, `file ${res.status}`)
      return {
        mediaType: res.headers.get('content-type') ?? 'application/octet-stream',
        base64: Buffer.from(await res.arrayBuffer()).toString('base64'),
      }
    },
    async submit(turnId, body) {
      const res = await call(`/api/agent-turns/${encodeURIComponent(turnId)}/result`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) throw new WorkdeckHttpError(res.status, `submit ${res.status}`)
    },
    async turnStatus(turnId) {
      const res = await call(`/api/agent-turns/${encodeURIComponent(turnId)}`)
      if (!res.ok) throw new WorkdeckHttpError(res.status, `turnStatus ${res.status}`)
      const b = (await res.json()) as { status?: unknown }
      if (typeof b.status !== 'string') throw new Error('turnStatus: status 없음')
      return b.status
    },
    async reportApproval(turnId, body) {
      const res = await call(`/api/agent-turns/${encodeURIComponent(turnId)}/approval`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) throw new WorkdeckHttpError(res.status, `approval ${res.status}`)
      const b = (await res.json()) as { relay?: unknown }
      return { relay: b.relay !== false }
    },
    async turnApproval(turnId) {
      const res = await call(`/api/agent-turns/${encodeURIComponent(turnId)}`)
      if (!res.ok) throw new WorkdeckHttpError(res.status, `turnApproval ${res.status}`)
      const a = ((await res.json()) as { approval?: { key?: unknown; decision?: unknown } | null })
        .approval
      if (!a || typeof a.key !== 'string') return null
      return {
        key: a.key,
        decision: a.decision === 'once' || a.decision === 'deny' ? a.decision : null,
      }
    },
    async runEnded(turnId, opts) {
      const res = await call(`/api/agent-turns/${encodeURIComponent(turnId)}/run-ended`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uncertain: opts.uncertain }),
      })
      if (!res.ok) throw new WorkdeckHttpError(res.status, `runEnded ${res.status}`)
    },
  }
}
