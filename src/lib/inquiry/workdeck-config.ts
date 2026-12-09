// 워크덱 기본 발송(Resend) 켜기 조건 — env 3종이 모두 있어야 켜진다(코드 배포와 기능 켜기 분리).
//   INQUIRY_REPLY_FROM_ADDRESS   예: reply@reply.workdeck.work
//   INQUIRY_REPLY_RESEND_API_KEY  발신 하위 도메인 전용 Sending 키(없으면 RESEND_API_KEY — 키가 도메인 제한이면 403)
//   INQUIRY_WORKDECK_SEND_SPACES 쉼표로 구분한 spaceId, `*` 이면 전체
import { sha256Hex } from '@/lib/inquiry/reply-rules'

export const WORKDECK_DAILY_LIMIT = 200

/** 기본 발송에 쓰는 Resend 키 — 발신 하위 도메인 전용 키를 먼저 쓴다 */
export function workdeckResendApiKey(): string | undefined {
  return process.env.INQUIRY_REPLY_RESEND_API_KEY?.trim() || process.env.RESEND_API_KEY
}

/** 이 Space 에서 기본 발송을 쓸 수 있으면 발신 주소, 아니면 null */
export function workdeckFromAddress(spaceId: string): string | null {
  const from = process.env.INQUIRY_REPLY_FROM_ADDRESS?.trim()
  if (!from || !workdeckResendApiKey()) return null
  const allowed = (process.env.INQUIRY_WORKDECK_SEND_SPACES ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return allowed.includes('*') || allowed.includes(spaceId) ? from : null
}

/** 회신 주소 승인 묶음용 해시 — 대소문자만 다른 주소는 같은 값 */
export const replyToHash = (email: string) => sha256Hex(email.trim().toLowerCase())
