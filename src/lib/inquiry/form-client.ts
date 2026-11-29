/** 공개 폼·편집 화면이 함께 쓰는 순수 로직(서버 의존 없음) */
import { z } from 'zod'
import {
  INQUIRY_BODY_MAX,
  INQUIRY_NAME_MAX,
  type InquiryFormFields,
} from '@/lib/validations/inquiry'

/** 동의 문구 — 수집 항목은 폼 설정에서, 보관 기간은 Space 설정에서 자동으로 만든다 */
export function buildConsentText(
  fields: Pick<InquiryFormFields, 'phone' | 'company'> & { questions?: unknown[] },
  retentionMonths: number
): string {
  const items = ['이름', '이메일']
  if (fields.phone.enabled) items.push('연락처')
  if (fields.company.enabled) items.push('회사·기관명')
  items.push('문의 내용')
  if (fields.questions?.length) items.push('추가 질문 답변')
  return `문의 답변을 위해 ${items.join('·')}을(를) 수집하며, 문의 처리 완료일(미처리 시 접수일)부터 ${retentionMonths}개월 보관 후 파기합니다. 동의하지 않을 수 있으나 이 경우 문의를 접수할 수 없습니다.`
}

/** 폼 설정에서 클라이언트 검증 스키마를 만든다(서버 스키마·checkAnswers 와 같은 규칙) */
export function buildInquiryClientSchema(fields: InquiryFormFields) {
  const optionalText = (max: number, required: boolean, label: string) =>
    required
      ? z.string().trim().min(1, `${label}을(를) 입력해 주세요`).max(max)
      : z.string().trim().max(max).optional()
  const answerShape: Record<string, z.ZodType> = {}
  for (const q of fields.questions) {
    const msg = `"${q.label}" 항목을 입력해 주세요`
    if (q.type === 'number') {
      const n = z.number({ error: msg })
      answerShape[q.id] = q.required ? n : n.optional()
    } else if (q.type === 'checkbox') {
      answerShape[q.id] = q.required ? z.literal(true, { error: msg }) : z.boolean().optional()
    } else if (q.type === 'select') {
      const s = z.enum(q.options as [string, ...string[]], { error: msg })
      answerShape[q.id] = q.required ? s : s.optional()
    } else {
      answerShape[q.id] = optionalText(500, q.required, `"${q.label}"`)
    }
  }
  return z.object({
    name: z.string().trim().min(1, '이름을 입력해 주세요').max(INQUIRY_NAME_MAX),
    email: z.string().trim().max(254).pipe(z.email('이메일 형식을 확인해 주세요')),
    phone: optionalText(50, fields.phone.enabled && fields.phone.required, '연락처'),
    company: optionalText(100, fields.company.enabled && fields.company.required, '회사·기관명'),
    answers: z.object(answerShape),
    body: z.string().trim().min(1, '문의 내용을 입력해 주세요').max(INQUIRY_BODY_MAX),
    consent: z.literal(true, { error: '개인정보 수집·이용에 동의해 주세요' }),
  })
}

/** 안전한 짧은 마크다운: 줄바꿈과 [텍스트](http(s)/mailto 링크)만 허용. 나머지는 모두 일반 텍스트. */
export type MarkdownPart = { text: string; href?: string }
const LINK_RE = /\[([^\]\n]{1,200})\]\(((?:https?:\/\/|mailto:)[^\s)]{1,500})\)/g

export function parseLinkMarkdown(line: string): MarkdownPart[] {
  const parts: MarkdownPart[] = []
  let last = 0
  for (const m of line.matchAll(LINK_RE)) {
    if (m.index > last) parts.push({ text: line.slice(last, m.index) })
    parts.push({ text: m[1]!, href: m[2]! })
    last = m.index + m[0].length
  }
  if (last < line.length) parts.push({ text: line.slice(last) })
  return parts
}
