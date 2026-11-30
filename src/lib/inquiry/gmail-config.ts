/** Gmail 연동 공용 설정 — 인증·DB 의존 없이 발송 코어와 OAuth 코어가 같이 쓴다. */

/** 전용 OAuth 클라이언트 — 둘 중 하나라도 없으면 null(호출부가 503) */
export function gmailClientFromEnv(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.GOOGLE_GMAIL_CLIENT_ID
  const clientSecret = process.env.GOOGLE_GMAIL_CLIENT_SECRET
  return clientId && clientSecret ? { clientId, clientSecret } : null
}

/** 메일함 삭제(exclusive)·발송(shared)·브랜드 설정 묶기(shared)가 같은 키로 직렬화한다 */
export const mailboxLockKey = (mailboxId: string) => `inquiry-mailbox:${mailboxId}`
