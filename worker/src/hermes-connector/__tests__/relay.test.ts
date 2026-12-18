/** @jest-environment node */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createMcpRelay, startRelay } from '../relay'
import { loadConfig } from '../index'

const SECRET = 's'.repeat(32)

interface Seen {
  headers: http.IncomingHttpHeaders
  url: string
}

function listen(server: http.Server): Promise<number> {
  return new Promise((res) =>
    server.listen(0, '127.0.0.1', () => res((server.address() as AddressInfo).port))
  )
}

function call(
  port: number,
  path: string,
  headers: Record<string, string>
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path, method: 'POST', headers }, (res) => {
      let body = ''
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
    })
    r.on('error', reject)
    r.end('{"x":1}')
  })
}

describe('relay', () => {
  let upstream: http.Server
  let relay: http.Server
  let relayPort: number
  let seen: Seen[]
  let active: { credential: string } | null

  beforeEach(async () => {
    seen = []
    active = null
    upstream = http.createServer((req, res) => {
      seen.push({ headers: req.headers, url: req.url ?? '' })
      res.writeHead(200, { 'content-type': 'application/json', 'x-up': '1' })
      res.end('{"ok":true}')
    })
    const upPort = await listen(upstream)
    relay = createMcpRelay({
      upstreamOrigin: `http://127.0.0.1:${upPort}`,
      secret: SECRET,
      getActive: () => active,
      idleCredential: 'wdw_connector',
    })
    relayPort = await listen(relay)
  })
  afterEach(() => {
    relay.close()
    upstream.close()
  })

  it('X-Relay-Secret 없음·불일치 → 401, upstream 미호출', async () => {
    active = { credential: 'wdk_turn_a' }
    expect((await call(relayPort, '/api/mcp/mcp', {})).status).toBe(401)
    expect(
      (await call(relayPort, '/api/mcp/mcp', { 'x-relay-secret': 'x'.repeat(32) })).status
    ).toBe(401)
    expect((await call(relayPort, '/api/mcp/mcp', { 'x-relay-secret': 'short' })).status).toBe(401)
    expect(seen).toHaveLength(0)
  })

  it('비밀 맞음 + 활성 작업 없음 → 409 가 아니라 연결기 토큰 bearer 로 upstream 전달(목록 전용)', async () => {
    const r = await call(relayPort, '/api/mcp/mcp', {
      'x-relay-secret': SECRET,
      authorization: 'Bearer hermes-supplied',
    })
    expect(r.status).toBe(200)
    expect(seen).toHaveLength(1)
    expect(seen[0].headers.authorization).toBe('Bearer wdw_connector')
    expect(seen[0].headers['x-relay-secret']).toBeUndefined()
  })

  it('idleCredential 이 없으면 활성 작업이 없을 때 409', async () => {
    const bare = createMcpRelay({
      upstreamOrigin: 'http://127.0.0.1:1',
      secret: SECRET,
      getActive: () => null,
    })
    const port = await listen(bare)
    expect((await call(port, '/api/mcp/mcp', { 'x-relay-secret': SECRET })).status).toBe(409)
    bare.close()
  })

  it('활성 작업 → authorization 교체, 비밀 헤더 제거, hop-by-hop 없음', async () => {
    active = { credential: 'wdk_turn_abc' }
    const r = await call(relayPort, '/api/mcp/mcp?a=1', {
      'x-relay-secret': SECRET,
      authorization: 'Bearer hermes-supplied',
      'proxy-authorization': 'x',
      te: 'trailers',
      'keep-alive': 'timeout=5',
      'x-custom': 'keep',
    })
    expect(r).toEqual({ status: 200, body: '{"ok":true}' })
    expect(seen).toHaveLength(1)
    const h = seen[0].headers
    expect(seen[0].url).toBe('/api/mcp/mcp?a=1')
    expect(h.authorization).toBe('Bearer wdk_turn_abc')
    expect(h['x-relay-secret']).toBeUndefined()
    expect(h['proxy-authorization']).toBeUndefined()
    expect(h.te).toBeUndefined()
    expect(h['keep-alive']).toBeUndefined()
    expect(h['x-custom']).toBe('keep')
  })

  it('Connection 헤더에 이름이 적힌 헤더도 전달하지 않는다', async () => {
    active = { credential: 'wdk_turn_abc' }
    await call(relayPort, '/api/mcp/mcp', {
      'x-relay-secret': SECRET,
      connection: 'close, x-drop-me',
      'x-drop-me': '1',
      'x-keep': '1',
    })
    expect(seen[0].headers['x-drop-me']).toBeUndefined()
    expect(seen[0].headers['x-keep']).toBe('1')
  })

  it('protectionBypass: upstream 에 붙고, 클라이언트가 보낸 같은 헤더는 대체되며 응답에 되돌리지 않는다', async () => {
    const bypassRelay = createMcpRelay({
      upstreamOrigin: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
      secret: SECRET,
      getActive: () => ({ credential: 'wdk_turn_abc' }),
      protectionBypass: 'bypass-1',
    })
    const port = await listen(bypassRelay)
    const r = await call(port, '/api/mcp/mcp', {
      'x-relay-secret': SECRET,
      'x-vercel-protection-bypass': 'client-supplied',
    })
    bypassRelay.close()
    expect(r.status).toBe(200)
    expect(seen[0].headers['x-vercel-protection-bypass']).toBe('bypass-1')
    expect(r.body).not.toContain('bypass-1')
    // 설정이 없으면 클라이언트가 보낸 값도 전달하지 않는다.
    active = { credential: 'wdk_turn_abc' }
    await call(relayPort, '/api/mcp/mcp', {
      'x-relay-secret': SECRET,
      'x-vercel-protection-bypass': 'client-supplied',
    })
    expect(seen[1].headers['x-vercel-protection-bypass']).toBeUndefined()
  })

  it('/api/mcp 밖 경로(점 세그먼트 우회 포함) → 404, upstream 미호출', async () => {
    active = { credential: 'wdk_turn_abc' }
    const h = { 'x-relay-secret': SECRET }
    expect((await call(relayPort, '/api/other', h)).status).toBe(404)
    expect((await call(relayPort, '/api/mcp/../agent-turns/claim', h)).status).toBe(404)
    expect((await call(relayPort, '/', h)).status).toBe(404)
    expect((await call(relayPort, '/api/mcp/..%2fagent-turns/claim', h)).status).toBe(404)
    expect((await call(relayPort, '/api/mcp/..%5Cx', h)).status).toBe(404)
    expect((await call(relayPort, '/api/mcp/a%2Fb', h)).status).toBe(404)
    expect(seen).toHaveLength(0)
  })
})

describe('startRelay', () => {
  it('127.0.0.1 에만 listen', async () => {
    const s = createMcpRelay({
      upstreamOrigin: 'http://127.0.0.1:1',
      secret: SECRET,
      getActive: () => null,
    })
    await startRelay(s, 0)
    expect((s.address() as AddressInfo).address).toBe('127.0.0.1')
    s.close()
  })
})

describe('loadConfig', () => {
  const base = {
    WORKDECK_API_URL: 'https://wd.example',
    HERMES_CONNECTOR_TOKEN: 'wdw_x',
    HERMES_API_KEY: 'k',
    HERMES_CONNECTOR_WORKER_ID: 'w1',
    RELAY_SECRET: SECRET,
  }
  it('필수 값이 모두 있으면 기본값을 채운다', () => {
    expect(loadConfig(base)).toMatchObject({
      hermesApiUrl: 'http://127.0.0.1:8642',
      relayPort: 18765,
      stateDir: '/state',
    })
  })
  it('RELAY_SECRET 32바이트 미만 → 시작 실패', () => {
    expect(() => loadConfig({ ...base, RELAY_SECRET: 'x'.repeat(31) })).toThrow(/RELAY_SECRET/)
    expect(() => loadConfig({ ...base, RELAY_SECRET: undefined })).toThrow(/RELAY_SECRET/)
    // RELAY_DISABLED=1(운영 Hermes)이면 비밀 없이도 시작하고 중계를 열지 않는다.
    expect(
      loadConfig({ ...base, RELAY_SECRET: undefined, RELAY_DISABLED: '1' }).relayDisabled
    ).toBe(true)
    expect(loadConfig(base).relayDisabled).toBe(false)
  })
})
