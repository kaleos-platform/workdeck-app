/** @jest-environment node */
import {
  DEFAULT_REPLY_MAIL_SHOW,
  htmlSignatureToText,
  renderReplyMail,
  tokenizeLinks,
  type ReplyMailContext,
} from '../reply-mail'

const identity = (
  over: Partial<ReplyMailContext['identity']> = {}
): ReplyMailContext['identity'] => ({
  name: '워크덱',
  logoUrl: 'https://app.workdeck.work/icon.png',
  accentColor: '#2563eb',
  contactEmail: 'cs@workdeck.work',
  contactPhone: '02-1234-5678',
  homepageUrl: 'https://workdeck.work',
  address: '서울시 강남구 1',
  businessNumber: '123-45-67890',
  links: [{ label: '블로그', url: 'https://blog.workdeck.work' }],
  ...over,
})

const render = (body: string, over: Partial<ReplyMailContext> = {}) =>
  renderReplyMail({
    identity: identity(),
    footerNote: '',
    show: DEFAULT_REPLY_MAIL_SHOW,
    body,
    ...over,
  })

describe('escape·링크 안전', () => {
  it('본문의 태그·따옴표는 글자로 보인다', () => {
    const { html } = render(`<script>alert(1)</script> "a" 'b'`)
    expect(html).not.toContain('<script>alert')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &quot;a&quot; &#39;b&#39;')
  })

  it('javascript: URL 은 링크가 되지 않는다', () => {
    const { html } = render('눌러 주세요 javascript:alert(1) 그리고 data:text/html,x')
    expect(html).not.toMatch(/href="javascript:/i)
    expect(html).not.toMatch(/href="data:/i)
  })

  it('URL 안의 따옴표로 속성을 깨지 못한다', () => {
    const { html } = render(`https://a.com/x"onmouseover="alert(1)`)
    // " 는 URL 토큰에 포함되지 않으므로 링크는 따옴표 앞에서 끝난다
    expect(html).not.toMatch(/href="[^"]*"onmouseover/)
    expect(html).toContain('href="https://a.com/x"')
  })
})

describe('자동 링크', () => {
  it('URL 끝의 마침표·괄호는 링크에서 뺀다', () => {
    expect(tokenizeLinks('(자세히: https://a.com/p).')).toEqual([
      { text: '(자세히: ' },
      { text: 'https://a.com/p', href: 'https://a.com/p' },
      { text: ').' },
    ])
    expect(tokenizeLinks('https://a.com/p.')[0].href).toBe('https://a.com/p')
  })

  it('이메일·전화를 인식하고 한 줄에 여러 개도 처리한다', () => {
    const pieces = tokenizeLinks(
      '메일 cs@workdeck.work 또는 02-1234-5678, 010-1234-5678, https://x.kr'
    )
    expect(pieces.filter((p) => p.href).map((p) => p.href)).toEqual([
      'mailto:cs@workdeck.work',
      'tel:0212345678',
      'tel:01012345678',
      'https://x.kr',
    ])
  })

  it('이메일 끝 마침표는 뺀다', () => {
    expect(tokenizeLinks('cs@workdeck.work.')[0]).toEqual({
      text: 'cs@workdeck.work',
      href: 'mailto:cs@workdeck.work',
    })
  })

  it('긴 숫자열의 일부를 전화로 보지 않는다', () => {
    expect(tokenizeLinks('주문 2026120912345678').some((p) => p.href)).toBe(false)
  })
})

describe('렌더러 HTML', () => {
  it('문단·줄바꿈: 빈 줄은 문단, 줄바꿈은 <br>', () => {
    const { html } = render('안녕하세요.\n감사합니다.\n\n두 번째 문단')
    expect(html.match(/<p class="t"/g)).toHaveLength(2)
    expect(html).toContain('안녕하세요.<br>감사합니다.')
  })

  it('로고는 https 일 때만 이미지, 아니면 이름 텍스트', () => {
    expect(render('x').html).toContain('<img src="https://app.workdeck.work/icon.png"')
    const http = render('x', { identity: identity({ logoUrl: 'http://a.com/l.png' }) }).html
    expect(http).not.toContain('<img')
    const js = render('x', { identity: identity({ logoUrl: 'javascript:alert(1)' }) }).html
    expect(js).not.toContain('<img')
    const off = render('x', { show: { ...DEFAULT_REPLY_MAIL_SHOW, logo: false } }).html
    expect(off).not.toContain('<img')
  })

  it('alt·src 속성의 따옴표를 escape 한다', () => {
    const { html } = render('x', { identity: identity({ name: '"><b>x' }) })
    expect(html).toContain('alt="&quot;&gt;&lt;b&gt;x"')
    expect(html).not.toContain('"><b>')
  })

  it('강조색은 #RRGGBB 만, 아니면 기본 파랑', () => {
    expect(render('x', { identity: identity({ accentColor: '#ff0000' }) }).html).toContain(
      'bgcolor="#ff0000"'
    )
    const bad = render('x', { identity: identity({ accentColor: 'red;}</style>' }) }).html
    expect(bad).not.toContain('red;}')
    expect(bad).toContain('bgcolor="#2563eb"')
  })

  it('하단: 안내 문구·연락처·링크는 설정대로 보인다', () => {
    const on = render('x', { footerNote: '평일 10-18시 운영' })
    expect(on.html).toContain('평일 10-18시 운영')
    expect(on.html).toContain('서울시 강남구 1')
    expect(on.html).toContain('href="https://blog.workdeck.work"')
    expect(on.text).toBe(
      [
        'x',
        '',
        '평일 10-18시 운영',
        '워크덱 · 서울시 강남구 1 · 02-1234-5678 · cs@workdeck.work · 사업자번호 123-45-67890',
        '홈페이지: https://workdeck.work',
        '블로그: https://blog.workdeck.work',
      ].join('\n')
    )
    const off = render('x', { show: { logo: true, contact: false, links: false } })
    expect(off.html).not.toContain('서울시 강남구 1')
    expect(off.html).not.toContain('blog.workdeck.work')
    expect(off.text).toBe('x')
  })

  it('http 가 아닌 링크 주소는 하단에 쓰지 않는다', () => {
    const { html } = render('x', {
      identity: identity({ homepageUrl: 'javascript:alert(1)', links: [] }),
    })
    expect(html).not.toContain('javascript:')
  })

  it('텍스트 파트는 본문 그대로(서명 포함)', () => {
    const body = '답변드립니다.\n\n감사합니다.\n워크덱 https://workdeck.work'
    const { text } = render(body, { show: { logo: true, contact: false, links: false } })
    expect(text).toBe(body)
  })
})

describe('htmlSignatureToText', () => {
  it('br/div/p 줄바꿈, 태그 제거, 엔티티 디코드', () => {
    const html = '<div>홍길동<br>대표 &amp; 팀장</div><div><p>02-1234-5678</p></div>'
    expect(htmlSignatureToText(html)).toBe('홍길동\n대표 & 팀장\n02-1234-5678')
  })
  it('링크는 글자와 주소가 다를 때만 괄호로 남긴다', () => {
    expect(
      htmlSignatureToText(
        '<a href="https://a.com">https://a.com</a> <a href="https://b.com/x">블로그</a>'
      )
    ).toBe('https://a.com 블로그 (https://b.com/x)')
  })
  it('script·javascript 링크를 버리고 1000자로 자른다', () => {
    expect(htmlSignatureToText('<script>x()</script><a href="javascript:x()">눌러</a>')).toBe(
      '눌러'
    )
    expect(htmlSignatureToText('가'.repeat(1500))).toHaveLength(1000)
  })
})

describe('자동 링크 성능', () => {
  it('긴 이메일 비슷한 입력도 빠르게 처리한다', () => {
    const started = Date.now()
    renderReplyMail({
      identity: {
        name: '워크덱',
        logoUrl: null,
        accentColor: null,
        contactEmail: null,
        contactPhone: null,
        homepageUrl: null,
        address: null,
        businessNumber: null,
        links: [],
      },
      footerNote: '',
      show: { logo: true, contact: true, links: true },
      body: 'a'.repeat(20000) + '@',
    })
    expect(Date.now() - started).toBeLessThan(100)
  })
})
