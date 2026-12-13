/** 카드 e2e 공용 가짜 Slack — fetch 를 가로채 chat.postMessage·chat.update·conversations.replies 를 흉내 낸다. */
export type FakeMessage = {
  ts: string
  channel: string
  thread_ts?: string
  text: string
  blocks?: unknown
  metadata?: { event_type: string; event_payload: Record<string, unknown> }
}
/** 호출마다 한 번 꺼내 쓰는 동작: ok(기본) · gate(풀릴 때까지 응답 지연 뒤 적용) · throwAfterApply(적용했지만 응답 유실) · reject(Slack 이 ok:false) */
export type Behavior =
  | { kind: 'gate'; gate: Promise<void> }
  | { kind: 'throwAfterApply' }
  | { kind: 'reject'; error: string }

export function installFakeSlack(opts: { callMs?: number; advance?: (ms: number) => void } = {}) {
  const messages: FakeMessage[] = []
  const calls: { method: string; body: Record<string, unknown> }[] = []
  const behaviors: Behavior[] = []
  let seq = 0
  const waiters: Array<{ n: number; resolve: () => void }> = []

  const spy = jest
    .spyOn(global, 'fetch')
    .mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      const method = url.pathname.replace('/api/', '')
      const body: Record<string, unknown> =
        init?.method === 'POST'
          ? JSON.parse(String(init.body))
          : Object.fromEntries(url.searchParams)
      calls.push({ method, body })
      for (const w of waiters.splice(0)) {
        if (calls.length >= w.n) w.resolve()
        else waiters.push(w)
      }
      opts.advance?.(opts.callMs ?? 0)
      const json = (o: unknown) => ({ json: async () => o }) as Response
      const b = behaviors.shift()
      if (b?.kind === 'reject') return json({ ok: false, error: b.error })
      if (b?.kind === 'gate') await b.gate
      let res: unknown
      if (method === 'chat.postMessage') {
        const m: FakeMessage = {
          ts: `${1000 + ++seq}.000100`,
          channel: String(body.channel),
          thread_ts: body.thread_ts as string | undefined,
          text: String(body.text),
          blocks: body.blocks,
          metadata: body.metadata as FakeMessage['metadata'],
        }
        messages.push(m)
        res = { ok: true, ts: m.ts, channel: m.channel }
      } else if (method === 'chat.update') {
        const m = messages.find((x) => x.ts === body.ts)
        if (!m) res = { ok: false, error: 'message_not_found' }
        else {
          m.text = String(body.text)
          m.blocks = body.blocks
          m.metadata = body.metadata as FakeMessage['metadata']
          res = { ok: true, ts: m.ts }
        }
      } else if (method === 'conversations.replies') {
        res = { ok: true, messages: messages.filter((m) => m.channel === body.channel) }
      } else res = { ok: false, error: 'unknown_method' }
      if (b?.kind === 'throwAfterApply') throw new Error('응답 유실')
      return json(res)
    })

  return {
    messages,
    calls,
    behaviors,
    count: (method: string) => calls.filter((c) => c.method === method).length,
    /** 호출이 n 번째까지 들어올 때까지 기다린다. */
    waitForCalls: (n: number) =>
      calls.length >= n
        ? Promise.resolve()
        : new Promise<void>((resolve) => waiters.push({ n, resolve })),
    restore: () => spy.mockRestore(),
  }
}
