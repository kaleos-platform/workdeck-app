import http from 'node:http'
import https from 'node:https'
import { timingSafeEqual } from 'node:crypto'

// RFC 9110 hop-by-hop 헤더. host·authorization·비밀 헤더는 따로 바꾼다.
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])
const DROP_REQUEST = new Set([
  ...HOP_BY_HOP,
  'host',
  'authorization',
  'x-relay-secret',
  'x-vercel-protection-bypass',
])

function secretMatches(given: string | string[] | undefined, secret: string): boolean {
  if (typeof given !== 'string') return false
  const a = Buffer.from(given)
  const b = Buffer.from(secret)
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * Hermes 의 MCP 클라이언트 → Workdeck `/api/mcp/*` 중계. Hermes 는 정적 헤더만 보낼 수 있어,
 * 활성 작업의 자격을 여기서 붙인다. 활성 작업이 없으면 idleCredential(연결기 토큰)을 붙인다 — Workdeck 은
 * 그 토큰을 목록 전용으로만 받아 initialize·tools/list 는 통과, 도구 실행은 거절한다. idleCredential 이 없으면 409.
 */
export function createMcpRelay(o: {
  upstreamOrigin: string
  secret: string
  getActive: () => { credential: string } | null
  /** 활성 작업이 없을 때 붙일 목록 전용 자격(연결기 토큰). */
  idleCredential?: string
  /** Vercel 미리보기 SSO 우회 값. 있으면 upstream 요청에만 붙인다(클라이언트 값은 항상 버린다). */
  protectionBypass?: string
}): http.Server {
  const upstream = new URL(o.upstreamOrigin)
  const client = upstream.protocol === 'https:' ? https : http
  return http.createServer((req, res) => {
    const reply = (status: number, message: string) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ message }))
    }
    if (!secretMatches(req.headers['x-relay-secret'], o.secret)) return reply(401, 'unauthorized')
    // 점 세그먼트를 먼저 정규화해 /api/mcp/../ 우회를 막는다.
    const url = new URL(req.url ?? '/', 'http://relay.invalid')
    // 인코딩된 슬래시·역슬래시는 upstream 이 경로를 다르게 풀 수 있어 거부한다.
    if (!url.pathname.startsWith('/api/mcp/') || /%2f|%5c/i.test(url.pathname))
      return reply(404, 'not found')
    const credential = o.getActive()?.credential ?? o.idleCredential
    if (!credential) return reply(409, 'no active turn')

    const headers: http.OutgoingHttpHeaders = {}
    // Connection 헤더에 이름이 적힌 헤더도 hop-by-hop 이다(RFC 9110 7.6.1).
    const named = String(req.headers.connection ?? '')
      .split(',')
      .map((t) => t.trim().toLowerCase())
    for (const [k, v] of Object.entries(req.headers))
      if (!DROP_REQUEST.has(k) && !named.includes(k)) headers[k] = v
    headers.authorization = `Bearer ${credential}`
    if (o.protectionBypass) headers['x-vercel-protection-bypass'] = o.protectionBypass
    const up = client.request(
      {
        protocol: upstream.protocol,
        hostname: upstream.hostname,
        port: upstream.port,
        method: req.method,
        path: url.pathname + url.search,
        headers,
      },
      (ur) => {
        const out: http.OutgoingHttpHeaders = {}
        for (const [k, v] of Object.entries(ur.headers)) if (!HOP_BY_HOP.has(k)) out[k] = v
        res.writeHead(ur.statusCode ?? 502, out)
        ur.pipe(res)
      }
    )
    up.on('error', () => {
      if (!res.headersSent) reply(502, 'upstream error')
      else res.destroy()
    })
    res.on('close', () => up.destroy())
    req.pipe(up)
  })
}

/** 중계는 같은 네트워크 네임스페이스의 Hermes 만 닿도록 루프백에만 바인드한다. */
export function startRelay(server: http.Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve())
  })
}
