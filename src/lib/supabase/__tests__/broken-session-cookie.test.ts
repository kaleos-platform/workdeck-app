/** @jest-environment node */

// 운영 2026-12-09: 서버가 두 조각 세션 쿠키 중 .0 만 받아 auth-js 가 TypeError 를 내고
// 토큰이 담긴 문자열을 console.error 로 남겼다. 실제 @supabase/ssr 클라이언트로 재현한다.
import { createChunks, stringToBase64URL } from '@supabase/ssr'
import { NextRequest } from 'next/server'
import { updateSession } from '../middleware'

const KEY = 'sb-testref-auth-token'
const session = JSON.stringify({
  access_token: 'FAKE_ACCESS_TOKEN',
  token_type: 'bearer',
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  refresh_token: 'FAKE_REFRESH_TOKEN',
  user: { id: 'u', user_metadata: { name: '가'.repeat(2000) } },
})
const chunks = createChunks(KEY, `base64-${stringToBase64URL(session)}`)

const realFetch = global.fetch
let logged: string[]

beforeAll(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://testref.supabase.co'
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
})
beforeEach(() => {
  logged = []
  for (const level of ['error', 'warn', 'log'] as const) {
    jest.spyOn(console, level).mockImplementation((...args) => {
      logged.push(args.map(String).join(' '))
    })
  }
  global.fetch = jest.fn(async () => Response.json({ id: 'u' })) as typeof fetch
})
afterEach(() => {
  jest.restoreAllMocks()
  global.fetch = realFetch
})

function request(cookies: Array<{ name: string; value: string }>) {
  return new NextRequest('https://app.workdeck.work/my-deck', {
    headers: {
      cookie: [...cookies.map((c) => `${c.name}=${c.value}`), 'wd_space=s1'].join('; '),
    },
  })
}

test.each([
  ['뒤 조각이 빠진 쿠키', [chunks[0]]],
  ['JSON 문자열로 이중 인코딩된 쿠키', [{ name: KEY, value: encodeURIComponent('"{}"') }]],
  ['base64 가 깨진 쿠키', [{ name: KEY, value: 'base64-!!!!' }]],
])('%s 는 토큰을 로그에 남기지 않고 지운 뒤 비로그인 처리한다', async (_label, cookies) => {
  const req = request(cookies)
  const { supabaseResponse, authenticated } = await updateSession(req)

  expect(authenticated).toBe(false)
  expect(logged.join('\n')).not.toContain('FAKE_')
  expect(logged.join('\n')).not.toContain('Cannot create property')
  for (const { name } of cookies) {
    expect(req.cookies.get(name)).toBeUndefined()
    expect(supabaseResponse.cookies.get(name)).toMatchObject({ value: '', maxAge: 0 })
  }
  expect(req.cookies.get('wd_space')?.value).toBe('s1')
})

test('온전한 조각 쿠키는 그대로 둔다', async () => {
  expect(chunks.length).toBeGreaterThan(1)
  const req = request(chunks)
  const { supabaseResponse, authenticated } = await updateSession(req)

  expect(authenticated).toBe(true)
  expect(req.cookies.get(`${KEY}.1`)?.value).toBe(chunks[1].value)
  expect(supabaseResponse.cookies.getAll()).toEqual([])
})

test('손상 세션을 지워도 OAuth code-verifier 쿠키는 남긴다', async () => {
  const verifier = { name: `${KEY}-code-verifier`, value: 'base64-InYi' }
  const req = request([chunks[0], verifier])
  const { supabaseResponse } = await updateSession(req)

  expect(req.cookies.get(verifier.name)?.value).toBe(verifier.value)
  expect(supabaseResponse.cookies.get(verifier.name)).toBeUndefined()
})
