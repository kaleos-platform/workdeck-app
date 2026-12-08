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
  return fetchImpl.mock.calls as unknown as Array<[string, { headers: Record<string, string> }]>
}

describe('workdeck-client', () => {
  it('protectionBypass 가 있으면 모든 요청에 x-vercel-protection-bypass 를 보낸다', async () => {
    const calls = await run('bp')
    expect(calls).toHaveLength(2)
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
})
