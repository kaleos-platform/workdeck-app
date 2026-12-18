/** @jest-environment node */
import {
  createHermesClient,
  HermesRejectedError,
  HermesRunNotFoundError,
  HermesUnreachableError,
} from '../hermes-client'

const mk = (impl: (url: string, init: RequestInit) => Promise<Response>) => {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const fetchImpl = jest.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return impl(url, init)
  })
  const client = createHermesClient({
    baseUrl: 'http://127.0.0.1:8642',
    apiKey: 'key1',
    fetchImpl: fetchImpl as unknown as typeof fetch,
  })
  return { client, calls }
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('hermes-client', () => {
  it('start: 키·세션·본문을 /v1/runs 로 보내고 run_id 를 돌려준다', async () => {
    const { client, calls } = mk(async () => json({ run_id: 'run_1', status: 'started' }, 202))
    const id = await client.start({
      sessionId: 'turn:t1',
      idempotencyKey: 't1',
      prompt: 'hi',
      images: [],
    })
    expect(id).toBe('run_1')
    expect(calls[0].url).toBe('http://127.0.0.1:8642/v1/runs')
    const h = calls[0].init.headers as Record<string, string>
    expect(h.Authorization).toBe('Bearer key1')
    expect(h['Idempotency-Key']).toBe('t1')
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ input: 'hi', session_id: 'turn:t1' })
  })

  it('start: 이미지는 같은 입력에서 같은 본문(재전송 지문 일치)으로 content 파트가 된다', async () => {
    const { client, calls } = mk(async () => json({ run_id: 'run_1' }, 202))
    const i = {
      sessionId: 'turn:t1',
      idempotencyKey: 't1',
      prompt: 'hi',
      images: [{ mediaType: 'image/png', base64: 'AAA' }],
    }
    await client.start(i)
    await client.start(i)
    expect(calls[0].init.body).toBe(calls[1].init.body)
    expect(JSON.parse(calls[0].init.body as string).input[0].content).toEqual([
      { type: 'text', text: 'hi' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
    ])
  })

  it('status: 진행 중 상태들은 running, 종료 상태는 그대로, output·error 전달', async () => {
    const seq = ['queued', 'stopping', 'waiting_for_approval', 'completed', 'failed']
    const { client } = mk(async () => {
      const s = seq.shift()!
      return json({
        run_id: 'r',
        status: s,
        output: s === 'completed' ? 'ok' : undefined,
        error: s === 'failed' ? 'bad' : undefined,
      })
    })
    expect((await client.status('r')).state).toBe('running')
    expect((await client.status('r')).state).toBe('running')
    expect((await client.status('r')).state).toBe('running')
    expect(await client.status('r')).toEqual({ state: 'completed', output: 'ok', error: undefined })
    expect(await client.status('r')).toMatchObject({ state: 'failed', error: 'bad' })
  })

  it('stop: POST /stop, 409(run_not_active)는 not_active 로 알린다', async () => {
    const { client, calls } = mk(async () => json({ error: 'x' }, 409))
    await expect(client.stop('r')).resolves.toBe('not_active')
    expect(calls[0].url).toBe('http://127.0.0.1:8642/v1/runs/r/stop')
    expect(calls[0].init.method).toBe('POST')
  })

  it('status 404 는 HermesRunNotFoundError, stop 404 는 not_active', async () => {
    const { client } = mk(async () => json({}, 404))
    await expect(client.status('r')).rejects.toBeInstanceOf(HermesRunNotFoundError)
    await expect(client.stop('r')).resolves.toBe('not_active')
  })

  it('네트워크 실패는 HermesUnreachableError, HTTP 오류는 일반 Error', async () => {
    const down = mk(async () => {
      throw new TypeError('fetch failed')
    })
    await expect(down.client.status('r')).rejects.toBeInstanceOf(HermesUnreachableError)
    await expect(down.client.ping()).rejects.toBeInstanceOf(HermesUnreachableError)
    const bad = mk(async () => json({}, 404))
    const e = await bad.client.status('r').catch((x) => x)
    expect(e).toBeInstanceOf(Error)
    expect(e).not.toBeInstanceOf(HermesUnreachableError)
  })

  it('start: 400·413·422 는 HermesRejectedError(run 이 만들어지지 않음), 409·5xx 는 확정 불가', async () => {
    for (const code of [400, 413, 422]) {
      const { client } = mk(async () => json({}, code))
      await expect(
        client.start({ sessionId: 's', idempotencyKey: 'k', prompt: 'p', images: [] })
      ).rejects.toBeInstanceOf(HermesRejectedError)
    }
    for (const code of [409, 500, 503]) {
      const { client } = mk(async () => json({}, code))
      const e = await client
        .start({ sessionId: 's', idempotencyKey: 'k', prompt: 'p', images: [] })
        .catch((x) => x)
      expect(e).not.toBeInstanceOf(HermesRejectedError)
    }
  })

  it('5xx(status·ping·stop)는 연결 실패처럼 HermesUnreachableError 로 센다', async () => {
    const { client } = mk(async () => json({}, 503))
    await expect(client.status('r')).rejects.toBeInstanceOf(HermesUnreachableError)
    await expect(client.ping()).rejects.toBeInstanceOf(HermesUnreachableError)
    await expect(client.stop('r')).rejects.toBeInstanceOf(HermesUnreachableError)
  })

  it('ping 이 4xx(키 불일치 등)여도 조용히 멈추지 않고 HermesUnreachableError', async () => {
    const { client } = mk(async () => json({}, 401))
    await expect(client.ping()).rejects.toBeInstanceOf(HermesUnreachableError)
  })

  it('status: waiting_for_approval 이면 approval(request_id·command·description)을 함께 돌려주고 state 는 running', async () => {
    const { client } = mk(async () =>
      json({
        status: 'waiting_for_approval',
        approval: { request_id: 'ab'.repeat(16), command: 'ls', description: 'd', choices: [] },
      })
    )
    expect(await client.status('r')).toMatchObject({
      state: 'running',
      approval: { requestId: 'ab'.repeat(16), command: 'ls', description: 'd' },
    })
  })

  it('status: request_id 가 없으면 requestId undefined, 다른 상태면 approval 없음', async () => {
    const a = mk(async () =>
      json({ status: 'waiting_for_approval', approval: { command: 'ls', description: 'd' } })
    )
    expect((await a.client.status('r')).approval?.requestId).toBeUndefined()
    const b = mk(async () => json({ status: 'running', approval: { request_id: 'x' } }))
    expect((await b.client.status('r')).approval).toBeUndefined()
  })

  it('approve: POST /approval {choice, request_id}, 200 → ok, 409 → not_pending, 그 외 throw', async () => {
    const ok = mk(async () => json({ ok: true }))
    expect(await ok.client.approve('run 1', 'once', 'rid')).toBe('ok')
    expect(ok.calls[0].url).toBe('http://127.0.0.1:8642/v1/runs/run%201/approval')
    expect(JSON.parse(ok.calls[0].init.body as string)).toEqual({
      choice: 'once',
      request_id: 'rid',
    })
    const conflict = mk(async () => json({ error: 'approval_not_pending' }, 409))
    expect(await conflict.client.approve('r', 'deny', 'rid')).toBe('not_pending')
    const bad = mk(async () => json({}, 400))
    await expect(bad.client.approve('r', 'once', 'rid')).rejects.toThrow('hermes approval 400')
  })
})
