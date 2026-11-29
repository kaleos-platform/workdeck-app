import { buildConsentText, buildInquiryClientSchema, parseLinkMarkdown } from '../form-client'
import { DEFAULT_INQUIRY_FIELDS, type InquiryFormFields } from '@/lib/validations/inquiry'

const off = { enabled: false, required: false }

describe('buildConsentText', () => {
  it('수집 항목은 켜진 항목만, 보관 기간은 설정값을 쓴다', () => {
    const base = buildConsentText({ phone: off, company: off }, 12)
    expect(base).toContain('이름·이메일·문의 내용')
    expect(base).not.toContain('연락처')
    expect(base).toContain('12개월')
    expect(base).toContain('문의 처리 완료일(미처리 시 접수일)부터 12개월 보관 후 파기')
    expect(base).not.toContain('추가 질문 답변')

    const full = buildConsentText(
      { phone: { enabled: true, required: false }, company: { enabled: true, required: true } },
      3
    )
    expect(full).toContain('이름·이메일·연락처·회사·기관명·문의 내용')
    expect(full).toContain('3개월')

    const withQuestions = buildConsentText(
      { phone: off, company: off, questions: [{ id: 'a' }] },
      6
    )
    expect(withQuestions).toContain('문의 내용·추가 질문 답변')
  })
})

describe('buildInquiryClientSchema', () => {
  const fields: InquiryFormFields = {
    ...DEFAULT_INQUIRY_FIELDS,
    phone: { enabled: true, required: true },
    questions: [
      { id: 'kind', type: 'select', label: '유형', required: true, options: ['A', 'B'] },
      { id: 'agree', type: 'checkbox', label: '소개서', required: false },
    ],
  }
  const valid = {
    name: '홍길동',
    email: 'a@b.co',
    phone: '010',
    answers: { kind: 'A' },
    body: '문의',
    consent: true,
  }

  it('올바른 입력은 통과한다', () => {
    expect(buildInquiryClientSchema(fields).safeParse(valid).success).toBe(true)
  })
  it('필수 연락처·필수 질문·동의가 없으면 실패한다', () => {
    const schema = buildInquiryClientSchema(fields)
    expect(schema.safeParse({ ...valid, phone: '' }).success).toBe(false)
    expect(schema.safeParse({ ...valid, answers: {} }).success).toBe(false)
    expect(schema.safeParse({ ...valid, answers: { kind: 'C' } }).success).toBe(false)
    expect(schema.safeParse({ ...valid, consent: false }).success).toBe(false)
  })
})

describe('parseLinkMarkdown', () => {
  it('http(s)/mailto 링크만 링크가 되고 나머지는 텍스트다', () => {
    expect(parseLinkMarkdown('블로그 [보기](https://a.co/x) 끝')).toEqual([
      { text: '블로그 ' },
      { text: '보기', href: 'https://a.co/x' },
      { text: ' 끝' },
    ])
    const evil = parseLinkMarkdown('[x](javascript:alert(1)) <img src=x onerror=1>')
    expect(evil.every((p) => !p.href)).toBe(true)
    expect(evil.map((p) => p.text).join('')).toContain('<img src=x onerror=1>')
  })
})
