import { emailBlocks, renderEmail } from '@/lib/email/layout'
import { FEEDBACK_TYPE_LABEL } from '@/lib/feedback/policy'
import type { UserFeedbackType } from '@/generated/prisma/enums'

export const REPLY_SUBJECT = '[워크덱] 보내주신 의견에 답변드립니다'
export const REPLY_TITLE = '보내주신 의견에 답변드립니다'
export const REPLY_FOOTER =
  '이 메일은 워크덱 「의견 남기기」로 보내주신 의견에 대한 답변입니다. 회신하시면 워크덱 팀이 받습니다.'
export const QUOTE_MAX = 300

/** 원문 앞 300자(코드포인트 기준, 넘으면 …) */
export function quoteOf(body: string) {
  const chars = Array.from(body.trim())
  return chars.length > QUOTE_MAX ? `${chars.slice(0, QUOTE_MAX).join('')}…` : chars.join('')
}

const lines = (text: string) => text.split(/\r?\n/)

export type ReplyContentInput = {
  /** 운영자가 쓴 답변 */
  body: string
  feedback: { type: UserFeedbackType; body: string; createdAt: Date }
}

/** 확인 Dialog 미리보기와 실제 발송이 같은 본문을 쓴다. 화면 경로·브라우저·작업 공간·운영자 정보는 넣지 않는다. */
export function renderFeedbackReply({ body, feedback }: ReplyContentInput) {
  const type = FEEDBACK_TYPE_LABEL[feedback.type]
  const date = feedback.createdAt.toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' })
  const quote = quoteOf(feedback.body)
  const html = renderEmail({
    preheader: REPLY_TITLE,
    header: { kind: 'workdeck' },
    body: [
      emailBlocks.heading(REPLY_TITLE),
      ...lines(body).map((line) => emailBlocks.paragraph(line)),
      emailBlocks.paragraph('보내주신 의견', { muted: true }),
      emailBlocks.details([
        ['유형', type],
        ['접수일', date],
        ['내용', quote],
      ]),
    ],
    footer: [REPLY_FOOTER],
  })
  const text = [
    REPLY_TITLE,
    '',
    body,
    '',
    '--- 보내주신 의견 ---',
    `유형: ${type}`,
    `접수일: ${date}`,
    quote,
    '',
    REPLY_FOOTER,
  ].join('\n')
  return { subject: REPLY_SUBJECT, html, text }
}
