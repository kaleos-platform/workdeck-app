import 'server-only'
import { buildAdminUrl } from '@/lib/domain'
import { FEEDBACK_TYPE_LABEL } from '@/lib/feedback/policy'
import { escapeMrkdwn as esc } from '@/lib/slack/mrkdwn'
import type { UserFeedbackType } from '@/generated/prisma/enums'

export const ENV_PREFIX =
  process.env.VERCEL_ENV === 'production'
    ? ''
    : `[${(process.env.VERCEL_ENV ?? 'local').toUpperCase()}] `

export type FeedbackNotifyInput = {
  id: string
  type: UserFeedbackType
  /** user: label = 이메일, agent: label = 에이전트 이름 */
  submitter: { kind: 'user' | 'agent'; label: string }
  spaceName: string | null
  pagePath: string | null
  body: string
  attachmentCount: number
  capReached: boolean
}

/** 의견 알림 웹훅 — 전용 웹훅을 먼저, 없으면 도입 신청(LEAD) 채널 */
export function feedbackWebhookUrl(): string | null {
  return process.env.FEEDBACK_SLACK_WEBHOOK_URL || process.env.LEAD_SLACK_WEBHOOK_URL || null
}

/** 웹훅으로 텍스트 전송. 성공 여부만 돌려주고 throw 하지 않는다 */
export async function postFeedbackSlack(url: string, text: string): Promise<boolean> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, unfurl_links: false, unfurl_media: false }),
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) console.error('[feedback] slack webhook', res.status)
    return res.ok
  } catch (e) {
    console.error('[feedback] slack 알림 실패:', (e as Error)?.message)
    return false
  }
}

/** 의견 접수 Slack 알림 — 절대 throw 하지 않는다. 원본·서명 URL은 싣지 않는다. */
export async function notifyFeedbackSlack(i: FeedbackNotifyInput): Promise<void> {
  const url = feedbackWebhookUrl()
  if (!url) return
  const body = i.body.length > 300 ? `${i.body.slice(0, 300)}…` : i.body
  const sender =
    i.submitter.kind === 'agent'
      ? `에이전트 ${esc(i.submitter.label)} (${esc(i.spaceName ?? '작업 공간 없음')})`
      : `${esc(i.submitter.label)}${i.spaceName ? ` / ${esc(i.spaceName)}` : ''}`
  const text = [
    `${ENV_PREFIX}:speech_balloon: 새 의견 (${FEEDBACK_TYPE_LABEL[i.type]})`,
    `보낸 사람: ${sender}`,
    ...(i.pagePath ? [`화면: ${esc(i.pagePath)}`] : []),
    esc(body),
    `첨부: ${i.attachmentCount}장${i.capReached ? ' (첨부 용량 상한 도달 — 이미지 미저장)' : ''}`,
    `관리: ${buildAdminUrl(`/admin/feedback/${i.id}`)}`,
  ].join('\n')
  await postFeedbackSlack(url, text)
}
