import { escapeMrkdwn, unescapeSlackText } from '../mrkdwn'

describe('unescapeSlackText', () => {
  it('&amp;·&lt;·&gt; 를 원래 글자로 돌린다', () => {
    expect(unescapeSlackText('a &amp;&amp; b')).toBe('a && b')
    expect(unescapeSlackText('&lt;file&gt;')).toBe('<file>')
  })
  it('&amp;lt; 는 한 번만 풀어 &lt; 가 된다', () => {
    expect(unescapeSlackText('&amp;lt;')).toBe('&lt;')
  })
  it('escapeMrkdwn 의 역함수', () => {
    const s = 'a & <b> &amp; c'
    expect(unescapeSlackText(escapeMrkdwn(s))).toBe(s)
  })
})
