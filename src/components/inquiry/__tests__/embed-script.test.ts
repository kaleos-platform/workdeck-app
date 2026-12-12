import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const scriptText = readFileSync(resolve(process.cwd(), 'public/inquiry/embed.js'), 'utf8')
type Api = {
  open(): void
  close(): void
  toggle(): void
  identify(t: string): void
  onIdentityExpired(cb: () => void): void
  q?: unknown[][]
}
const host = window as unknown as { WorkdeckInquiry: Api }
let cleanup: (() => void)[] = []
function setup(mode = 'api', q?: unknown[][], deferBody = false) {
  document.body.innerHTML = `<script src="https://forms.example/inquiry/embed.js" data-form="12345678" data-mode="${mode}" data-source="app"></script>`
  host.WorkdeckInquiry = { q } as Api
  const original = window.addEventListener.bind(window)
  jest.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
    original(type, listener, options)
    cleanup.push(() => window.removeEventListener(type, listener, options))
  })
  const body = deferBody
    ? jest.spyOn(document, 'body', 'get').mockReturnValue(null as unknown as HTMLElement)
    : null
  new Function(scriptText)()
  body?.mockRestore()
  return host.WorkdeckInquiry
}
function message(
  type: string,
  source: MessageEventSource | null,
  origin = 'https://forms.example',
  rest = {}
) {
  window.dispatchEvent(
    new MessageEvent('message', {
      data: { type: `workdeck-inquiry:${type}`, ...rest },
      source,
      origin,
    })
  )
}
afterEach(() => {
  cleanup.forEach((f) => f())
  cleanup = []
  jest.restoreAllMocks()
  document.body.innerHTML = ''
})
it('api는 버튼 없이 open/close/toggle로 패널을 제어한다', () => {
  const api = setup()
  expect(document.querySelector('button')).toBeNull()
  expect(document.querySelector('iframe')).toBeNull()
  api.open()
  const f = document.querySelector('iframe')!
  expect(f.style.bottom).toBe('20px')
  expect(f.src).toContain('launcher=1')
  api.close()
  expect(f.style.display).toBe('none')
  api.toggle()
  expect(f.style.display).toBe('block')
})
it('queue identify→open, ready마다 한 번 전송하고 origin/source를 검사한다', () => {
  const api = setup('api', [['identify', 'secret-token'], ['open']])
  const f = document.querySelector('iframe')!
  expect(f).not.toBeNull()
  const post = jest.spyOn(f.contentWindow!, 'postMessage')
  message('ready', window)
  message('ready', f.contentWindow, 'https://other.example')
  expect(post).not.toHaveBeenCalled()
  message('ready', f.contentWindow)
  expect(post).toHaveBeenLastCalledWith(
    { type: 'workdeck-inquiry:identify', token: 'secret-token', identityId: 1 },
    'https://forms.example'
  )
  expect(post).toHaveBeenCalledTimes(1)
  api.identify('new-token')
  expect(post).toHaveBeenCalledTimes(2)
  expect(f.src).not.toContain('token')
  expect(document.body.innerHTML).not.toContain('secret-token')
  const expired = jest.fn()
  api.onIdentityExpired(expired)
  message('identity-expired', window)
  expect(expired).not.toHaveBeenCalled()
  message('identity-expired', f.contentWindow, undefined, { identityId: 2 })
  expect(expired).toHaveBeenCalledTimes(1)
  message('ready', f.contentWindow)
  expect(post).toHaveBeenCalledTimes(2)
})
it('launcher 버튼·Esc·close·모바일 배치를 유지한다', () => {
  setup('launcher')
  const button = document.querySelector('button')!
  button.click()
  const f = document.querySelector('iframe')!
  expect(f.style.bottom).toBe('76px')
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  expect(f.style.display).toBe('none')
  button.click()
  message('close', window)
  expect(f.style.display).toBe('block')
  message('close', f.contentWindow)
  expect(f.style.display).toBe('none')
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
  button.click()
  window.dispatchEvent(new Event('resize'))
  expect(f.style.width).toBe('100%')
  expect(button.style.display).toBe('none')
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 })
})
it('inline 높이 메시지는 source/origin 검사와 크기 제한을 유지한다', () => {
  setup('inline')
  const f = document.querySelector('iframe')!
  message('height', window, undefined, { height: 9999 })
  expect(f.style.height).toBe('640px')
  message('height', f.contentWindow, undefined, { height: 9999 })
  expect(f.style.height).toBe('5000px')
})
it('ready 뒤 load가 도착해도 identify가 전송되고 새 ready에서 한 번 다시 보낸다', () => {
  const api = setup()
  api.open()
  const f = document.querySelector('iframe')!
  const post = jest.spyOn(f.contentWindow!, 'postMessage')
  message('ready', f.contentWindow)
  f.dispatchEvent(new Event('load'))
  api.identify('fresh')
  expect(post).toHaveBeenCalledTimes(1)
  message('ready', f.contentWindow)
  expect(post).toHaveBeenCalledTimes(2)
})
it('만료 알림 뒤 동일한 서명값은 재전송하지 않는다', () => {
  const api = setup()
  api.open()
  const f = document.querySelector('iframe')!
  const post = jest.spyOn(f.contentWindow!, 'postMessage')
  message('ready', f.contentWindow)
  api.identify('expired')
  message('identity-expired', f.contentWindow, undefined, { identityId: 1 })
  api.identify('expired')
  expect(post).toHaveBeenCalledTimes(1)
})

it('head에서 body 준비 전에 호출한 open도 DOM 준비 후 실행한다', () => {
  const api = setup('api', undefined, true)
  api.identify('head-token')
  api.open()
  expect(document.querySelector('iframe')).toBeNull()
  document.dispatchEvent(new Event('DOMContentLoaded'))
  const f = document.querySelector('iframe')!
  expect(f).not.toBeNull()
  expect(f.style.display).toBe('block')
})

it('이전 A의 만료 알림은 현재 B를 무효화하지 않고 B를 다시 전달한다', () => {
  const api = setup()
  api.open()
  const f = document.querySelector('iframe')!
  const post = jest.spyOn(f.contentWindow!, 'postMessage')
  const expired = jest.fn()
  api.onIdentityExpired(expired)
  message('ready', f.contentWindow)
  api.identify('A')
  api.identify('B')
  message('identity-expired', f.contentWindow, undefined, { identityId: 1 })
  expect(expired).not.toHaveBeenCalled()
  expect(post).toHaveBeenLastCalledWith(
    { type: 'workdeck-inquiry:identify', token: 'B', identityId: 2 },
    'https://forms.example'
  )
  message('ready', f.contentWindow)
  expect(post).toHaveBeenLastCalledWith(
    { type: 'workdeck-inquiry:identify', token: 'B', identityId: 2 },
    'https://forms.example'
  )
  message('identity-expired', f.contentWindow)
  expect(expired).toHaveBeenCalledTimes(1)
  message('ready', f.contentWindow)
  expect(post).toHaveBeenLastCalledWith(
    { type: 'workdeck-inquiry:identify', token: 'B', identityId: 2 },
    'https://forms.example'
  )
})
