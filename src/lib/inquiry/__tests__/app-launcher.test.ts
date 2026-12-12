import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
let openWorkdeckInquiry: typeof import('../app-launcher').openWorkdeckInquiry
jest.mock('sonner', () => ({ toast: { error: jest.fn() } }))

beforeEach(async () => {
  jest.resetModules()
  openWorkdeckInquiry = (await import('../app-launcher')).openWorkdeckInquiry
  delete window.WorkdeckInquiry
  window.history.replaceState(null, '', '/my-deck?private=1#hash')
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ token: 'first' }) })
})
it('identify 후 open하고 만료 콜백은 한 번 등록해 새 토큰을 받는다', async () => {
  const calls: string[] = []
  const api = {
    open: jest.fn(() => calls.push('open')),
    close: jest.fn(),
    toggle: jest.fn(),
    identify: jest.fn((token: string) => calls.push(token)),
    onIdentityExpired: jest.fn<void, [() => void | Promise<void>]>(),
  }
  window.WorkdeckInquiry = api
  await openWorkdeckInquiry()
  expect(calls).toEqual(['first', 'open'])
  expect(fetch).toHaveBeenCalledWith(
    '/api/inquiry-identity',
    expect.objectContaining({ body: JSON.stringify({ page: '/my-deck' }), cache: 'no-store' })
  )
  await openWorkdeckInquiry()
  expect(api.onIdentityExpired).toHaveBeenCalledTimes(1)
  jest
    .mocked(fetch)
    .mockResolvedValue({ ok: true, json: async () => ({ token: 'fresh' }) } as Response)
  await api.onIdentityExpired.mock.calls[0][0]()
  expect(calls.at(-1)).toBe('fresh')
  expect(api.open).toHaveBeenCalledTimes(2)
})
it('token null이면 identify 없이 open한다', async () => {
  jest
    .mocked(fetch)
    .mockResolvedValue({ ok: true, json: async () => ({ token: null }) } as Response)
  await openWorkdeckInquiry()
  expect(window.WorkdeckInquiry?.q?.map((item) => item[0])).toEqual(['onIdentityExpired', 'open'])
})
it('로드 전 method tuple 큐를 기존 embed가 재생한다', async () => {
  await openWorkdeckInquiry()
  expect(window.WorkdeckInquiry?.q?.map((item) => item[0])).toEqual([
    'onIdentityExpired',
    'identify',
    'open',
  ])
  document.body.innerHTML =
    '<script src="https://app.test/inquiry/embed.js" data-form="12345678" data-mode="api" data-source="app"></script>'
  new Function(readFileSync(resolve(process.cwd(), 'public/inquiry/embed.js'), 'utf8'))()
  expect(document.querySelector('iframe')).not.toBeNull()
  window.WorkdeckInquiry?.close?.()
})
it.each([401, 409])('API %s이면 이전 identity로 열지 않는다', async (status) => {
  jest.mocked(fetch).mockResolvedValue({ ok: false, status } as Response)
  await expect(openWorkdeckInquiry()).resolves.toBeUndefined()
  expect(window.WorkdeckInquiry?.q).toBeUndefined()
})
it('네트워크 오류를 처리하고 열지 않는다', async () => {
  jest.mocked(fetch).mockRejectedValue(new Error('network'))
  await expect(openWorkdeckInquiry()).resolves.toBeUndefined()
  expect(window.WorkdeckInquiry?.q).toBeUndefined()
})
it('기존 q-only stub의 명령을 보존하고 새 명령을 순서대로 추가한다', async () => {
  const q: NonNullable<NonNullable<Window['WorkdeckInquiry']>['q']> = [['close']]
  window.WorkdeckInquiry = { q }
  await openWorkdeckInquiry()
  expect(window.WorkdeckInquiry?.q).toBe(q)
  expect(q.map((item) => item[0])).toEqual(['close', 'onIdentityExpired', 'identify', 'open'])
  expect(q[2]).toEqual(['identify', 'first'])
})
