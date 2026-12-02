import { quoteOf, renderFeedbackReply } from '../reply-content'

const feedback = (body: string) => ({
  type: 'BUG' as const,
  body,
  createdAt: new Date('2026-12-01T03:00:00Z'),
})

describe('renderFeedbackReply', () => {
  it('답변·의견 원문의 HTML 을 escape 한다', () => {
    const { html } = renderFeedbackReply({
      body: '<script>alert(1)</script>',
      feedback: feedback('<img src=x onerror=1>'),
    })
    expect(html).not.toContain('<script>alert')
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;script&gt;')
    expect(html).toContain('&lt;img src=x onerror=1&gt;')
  })

  it('답변 줄바꿈을 줄마다 문단으로 만들고 텍스트 버전은 그대로 둔다', () => {
    const { html, text } = renderFeedbackReply({ body: '첫줄\n둘째줄', feedback: feedback('원문') })
    expect(html).toContain('>첫줄</p>')
    expect(html).toContain('>둘째줄</p>')
    expect(text).toContain('첫줄\n둘째줄')
  })

  it('원문은 앞 300자만 인용하고 넘으면 …을 붙인다', () => {
    expect(quoteOf('a'.repeat(300))).toBe('a'.repeat(300))
    expect(quoteOf('a'.repeat(301))).toBe(`${'a'.repeat(300)}…`)
    const { html, text } = renderFeedbackReply({ body: '답', feedback: feedback('b'.repeat(500)) })
    expect(html).toContain(`${'b'.repeat(300)}…`)
    expect(html).not.toContain('b'.repeat(301))
    expect(text).not.toContain('b'.repeat(301))
  })

  it('유형·접수일(서울 기준)·제목을 넣고 화면 경로·브라우저·작업 공간 문구는 넣지 않는다', () => {
    const { subject, html, text } = renderFeedbackReply({ body: '답', feedback: feedback('원문') })
    expect(subject).toBe('[워크덱] 보내주신 의견에 답변드립니다')
    for (const s of [html, text]) {
      expect(s).toContain('서비스 오류')
      expect(s).toContain('2026. 12. 1.')
      expect(s).not.toMatch(/화면 경로|브라우저|작업 공간|pagePath|userAgent|메모/)
    }
  })
})
