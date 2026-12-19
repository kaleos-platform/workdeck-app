/** @jest-environment node */
import { createWorkdeckClient } from '../workdeck-client'

const run = async (protectionBypass?: string) => {
  const fetchImpl = jest.fn(
    async () => new Response(JSON.stringify({ turn: null }), { status: 200 })
  )
  const c = createWorkdeckClient({
    baseUrl: 'https://wd.example',
    token: 'wdw_x',
    protectionBypass,
    fetchImpl: fetchImpl as unknown as typeof fetch,
  })
  await c.claim('w1')
  await c.submit('t1', { ok: false, error: 'e' })
  await c.turnStatus('t1').catch(() => undefined)
  await c.runEnded('t1', { uncertain: true })
  return fetchImpl.mock.calls as unknown as Array<[string, { headers: Record<string, string> }]>
}

describe('workdeck-client', () => {
  it('protectionBypass 가 있으면 모든 요청에 x-vercel-protection-bypass 를 보낸다', async () => {
    const calls = await run('bp')
    expect(calls).toHaveLength(4)
    for (const [, init] of calls) {
      expect(init.headers['x-vercel-protection-bypass']).toBe('bp')
      expect(init.headers['x-worker-api-key']).toBe('wdw_x')
    }
  })
  it('없으면 헤더를 보내지 않는다', async () => {
    for (const [, init] of await run()) {
      expect(init.headers['x-vercel-protection-bypass']).toBeUndefined()
    }
  })
  it('turnStatus: GET /api/agent-turns/:id 의 status, runEnded: POST run-ended {uncertain}', async () => {
    const fetchImpl = jest.fn(async () => new Response(JSON.stringify({ status: 'RUNNING' })))
    const c = createWorkdeckClient({
      baseUrl: 'https://wd.example',
      token: 'wdw_x',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    expect(await c.turnStatus('t1')).toBe('RUNNING')
    await c.runEnded('t1', { uncertain: true })
    const calls = fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>
    expect(calls[0][0]).toBe('https://wd.example/api/agent-turns/t1')
    expect(calls[1][0]).toBe('https://wd.example/api/agent-turns/t1/run-ended')
    expect(calls[1][1].body).toBe('{"uncertain":true}')
  })

  it('reportApproval: POST /approval 본문 그대로, relay:false 응답을 전한다, 오류는 WorkdeckHttpError', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ relay: false })))
      .mockResolvedValueOnce(new Response('{}', { status: 400 }))
    const c = createWorkdeckClient({
      baseUrl: 'https://wd.example',
      token: 'wdw_x',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    const body = { event: 'resolved', key: 'k', outcome: 'applied' } as const
    expect(await c.reportApproval('t1', body)).toEqual({ relay: false })
    expect(fetchImpl.mock.calls[0][0]).toBe('https://wd.example/api/agent-turns/t1/approval')
    expect(fetchImpl.mock.calls[0][1].body).toBe(JSON.stringify(body))
    await expect(c.reportApproval('t1', body)).rejects.toMatchObject({ status: 400 })
  })

  it('turnApproval: 응답의 approval {key, decision}, 없으면 null', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ status: 'RUNNING', approval: { key: 'k', decision: 'once' } })
        )
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'RUNNING', approval: null })))
    const c = createWorkdeckClient({
      baseUrl: 'https://wd.example',
      token: 'wdw_x',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    expect(await c.turnApproval('t1')).toEqual({ key: 'k', decision: 'once' })
    expect(await c.turnApproval('t1')).toBeNull()
  })
})
