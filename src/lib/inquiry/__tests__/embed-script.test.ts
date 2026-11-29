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

function post(source: unknown, data: unknown) {
  window.dispatchEvent(new MessageEvent('message', { data, source: source as Window }))
}

describe('embed.js', () => {
  it('앱 오리진의 폼 iframe 을 만든다', () => {
    const f = mount({ 'data-form': 'abcd1234-ef', 'data-source': 'home_page' })
    expect(f?.getAttribute('src')).toBe(
      'https://app.example.com/f/abcd1234-ef?embed=1&source=home_page'
    )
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
})
