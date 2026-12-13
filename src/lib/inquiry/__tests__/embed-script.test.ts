import fs from 'node:fs'
import path from 'node:path'

const code = fs.readFileSync(path.join(process.cwd(), 'public/inquiry/embed.js'), 'utf8')

function mount(attrs: Record<string, string>) {
  document.body.innerHTML = ''
  const el = document.createElement('script')
  el.setAttribute('src', 'https://app.example.com/inquiry/embed.js')
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  document.body.appendChild(el)
  // jsdom 은 appendChild 한 script 를 실행하지 않는다 — currentScript 대신 data-form 선택자 경로로 직접 실행
  new Function(code)()
  return document.querySelector('iframe')
}

const ORIGIN = 'https://app.example.com'

function post(source: unknown, data: unknown, origin = ORIGIN) {
  window.dispatchEvent(new MessageEvent('message', { data, source: source as Window, origin }))
}

function panel() {
  return document.querySelector('iframe')
}
function button() {
  return document.querySelector('button') as HTMLButtonElement | null
}

describe('embed.js', () => {
  it('앱 오리진의 폼 iframe 을 만든다', () => {
    const f = mount({ 'data-form': 'abcd1234-ef', 'data-source': 'home_page' })
    expect(f?.getAttribute('src')).toBe(
      'https://app.example.com/f/abcd1234-ef?embed=1&source=home_page'
    )
  })
  it('인라인 iframe 에는 launcher=1 이 없다', () => {
    expect(mount({ 'data-form': 'abcd1234-ef' })?.getAttribute('src')).not.toContain('launcher')
  })
  it('잘못된 data-form 이면 아무것도 만들지 않는다', () => {
    expect(mount({ 'data-form': '"><x' })).toBeNull()
  })
  it('높이는 200~5000 으로 자르고 이 iframe 의 메시지만 받는다', () => {
    const f = mount({ 'data-form': 'abcd1234-ef' })!
    const win = f.contentWindow
    post(win, { type: 'workdeck-inquiry:height', height: 50 })
    expect(f.style.height).toBe('200px')
    post(win, { type: 'workdeck-inquiry:height', height: 99999 })
    expect(f.style.height).toBe('5000px')
    post(win, { type: 'workdeck-inquiry:height', height: 812.2 })
    expect(f.style.height).toBe('813px')
    post(win, { type: 'workdeck-inquiry:height', height: 'abc' })
    expect(f.style.height).toBe('813px')
    post(window, { type: 'workdeck-inquiry:height', height: 400 }) // 다른 출처의 창
    expect(f.style.height).toBe('813px')
    post(win, { type: 'other', height: 400 })
    expect(f.style.height).toBe('813px')
  })
  it('같은 iframe 이라도 origin 이 다르면 height 를 무시한다', () => {
    const f = mount({ 'data-form': 'abcd1234-ef' })!
    post(f.contentWindow, { type: 'workdeck-inquiry:height', height: 400 }, 'https://evil.example')
    expect(f.style.height).toBe('640px')
  })
  it('data-mode 없으면 버튼 없이 스크립트 앞에 인라인 iframe', () => {
    const f = mount({ 'data-form': 'abcd1234-ef' })!
    expect(f.nextElementSibling?.tagName).toBe('SCRIPT')
    expect(button()).toBeNull()
  })

  describe('launcher', () => {
    const L = { 'data-form': 'abcd1234-ef', 'data-mode': 'launcher' }
    afterEach(() => {
      Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true })
    })

    it('버튼만 있고 iframe 은 없다. 클릭하면 iframe 이 생기고 다시 누르면 닫힌다', () => {
      mount(L)
      expect(panel()).toBeNull()
      const b = button()!
      expect(b.textContent).toBe('문의하기')
      expect(b.getAttribute('aria-expanded')).toBe('false')
      expect(b.style.zIndex).toBe('2147483000')
      b.click()
      const f = panel()!
      expect(f.getAttribute('src')).toBe('https://app.example.com/f/abcd1234-ef?embed=1&launcher=1')
      expect(f.title).toBe('문의하기')
      expect(f.style.width).toBe('380px')
      expect(f.style.height).toBe('600px')
      expect(b.getAttribute('aria-expanded')).toBe('true')
      b.click()
      expect(f.style.display).toBe('none')
      b.click()
      expect(document.querySelectorAll('iframe')).toHaveLength(1)
      expect(f.style.display).not.toBe('none')
    })
    it('data-label 13자면 기본 문구, 12자는 그대로, position left', () => {
      mount({ ...L, 'data-label': '1234567890123' })
      expect(button()!.textContent).toBe('문의하기')
      mount({ ...L, 'data-label': '123456789012', 'data-position': 'left' })
      expect(button()!.textContent).toBe('123456789012')
      expect(button()!.style.left).not.toBe('')
      expect(button()!.style.right).toBe('')
    })
    it('좁은 화면은 전체 화면이고 버튼이 숨겨진다', () => {
      Object.defineProperty(window, 'innerWidth', { value: 400, configurable: true })
      mount(L)
      button()!.click()
      expect(panel()!.style.width).toBe('100%')
      expect(button()!.style.display).toBe('none')
    })
    it('close 메시지는 그 iframe + 같은 origin 일 때만 닫는다', () => {
      mount({ ...L, 'data-source': 'home' })
      button()!.click()
      const f = panel()!
      expect(f.getAttribute('src')).toContain('&source=home')
      const close = { type: 'workdeck-inquiry:close' }
      post(window, close)
      post(f.contentWindow, close, 'https://evil.example')
      expect(f.style.display).not.toBe('none')
      post(f.contentWindow, close)
      expect(f.style.display).toBe('none')
      expect(button()!.getAttribute('aria-expanded')).toBe('false')
    })
    it('Esc 로 닫는다', () => {
      mount(L)
      button()!.click()
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      expect(panel()!.style.display).toBe('none')
    })
    it('launcher 에서도 height 메시지로 iframe 크기를 바꾸지 않는다', () => {
      mount(L)
      button()!.click()
      post(panel()!.contentWindow, { type: 'workdeck-inquiry:height', height: 900 })
      expect(panel()!.style.height).toBe('600px')
    })
    it('잘못된 data-form 이면 아무것도 안 그린다', () => {
      mount({ ...L, 'data-form': '"><x' })
      expect(button()).toBeNull()
    })
    it('resize 하면 전체 화면/패널 배치를 다시 계산한다', () => {
      mount(L)
      button()!.click()
      expect(panel()!.style.width).toBe('380px')
      Object.defineProperty(window, 'innerWidth', { value: 400, configurable: true })
      window.dispatchEvent(new Event('resize'))
      expect(panel()!.style.width).toBe('100%')
      expect(button()!.style.display).toBe('none')
    })
    it('버튼에 aria-haspopup/aria-controls 가 있고 패널 id 와 맞는다', () => {
      mount(L)
      const b = button()!
      expect(b.getAttribute('aria-haspopup')).toBe('dialog')
      b.click()
      expect(panel()!.id).toBe(b.getAttribute('aria-controls'))
    })
    it('body 가 없을 때 실행해도 DOMContentLoaded 뒤 버튼이 생긴다', () => {
      document.body.innerHTML = ''
      const el = document.createElement('script')
      el.setAttribute('src', 'https://app.example.com/inquiry/embed.js')
      el.setAttribute('data-form', L['data-form'])
      el.setAttribute('data-mode', 'launcher')
      document.head.appendChild(el)
      const bodyGetter = jest.spyOn(document, 'body', 'get').mockReturnValue(null as never)
      try {
        new Function(code)()
        expect(button()).toBeNull()
      } finally {
        bodyGetter.mockRestore()
        el.remove()
      }
      document.dispatchEvent(new Event('DOMContentLoaded'))
      expect(button()).not.toBeNull()
    })
  })
})

it('제3자 사이트에서 실행되므로 ES2019 선택적 catch 바인딩을 쓰지 않는다', () => {
  expect(code).not.toMatch(/catch\s*\{/)
})
