/** Gmail 연동 공용 설정 — 인증·DB 의존 없이 발송 코어와 OAuth 코어가 같이 쓴다. */

/** 메일함 삭제(exclusive)·발송(shared)·브랜드 설정 묶기(shared)가 같은 키로 직렬화한다 */
export const mailboxLockKey = (mailboxId: string) => `inquiry-mailbox:${mailboxId}`

/** Space 의 Gmail OAuth 클라이언트 저장(exclusive)·콜백 메일함 저장(exclusive)을 직렬화한다 */
export const gmailClientLockKey = (spaceId: string) => `inquiry-gmail-client:${spaceId}`

/** Google OAuth 웹 클라이언트 ID 형식 */
export const GMAIL_CLIENT_ID_RE = /^[0-9a-z-]+\.apps\.googleusercontent\.com$/
