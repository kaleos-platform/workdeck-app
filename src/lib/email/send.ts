import 'server-only'

// 공용 메일 발송 — Resend REST. RESEND_API_KEY 미설정(로컬·테스트)이면 보내지 않고 false.
// 실패는 throw 한다 — 호출 측이 사용자 흐름을 막지 않게 잡아서 로깅한다.

export type SendEmailInput = {
  from: string
  to: string | string[]
  subject: string
  html: string
  text?: string
  replyTo?: string | string[]
  /** 같은 키 재요청은 Resend 가 24시간 안에 한 번만 발송한다 */
  idempotencyKey?: string
  /** Resend 태그 — 웹훅 이벤트를 용도별로 가를 때 쓴다 */
  tags?: { name: string; value: string }[]
}

const TIMEOUT_MS = 5000

export const NOREPLY_ADDRESS = 'noreply@workdeck.work'

export { escapeHtml } from './layout'

/** 발신 표시 이름 — 헤더 주입·따옴표 깨짐을 막기 위해 제어문자·따옴표·꺾쇠를 제거한다 */
export function formatFrom(displayName: string, address = NOREPLY_ADDRESS) {
  const cleaned = displayName
    .replace(/[\u0000-\u001f\u007f"\\<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  // 코드포인트 단위로 잘라 서로게이트 쌍(이모지)이 깨지지 않게 한다
  const safe = Array.from(cleaned).slice(0, 80).join('').trim()
  return safe ? `"${safe}" <${address}>` : address
}

/** Resend 로 보내는 요청 본문 — 발송·재확인(같은 키·같은 본문)이 같은 값을 쓴다 */
export function buildResendBody(input: SendEmailInput) {
  return {
    from: input.from,
    to: input.to,
    subject: input.subject,
    html: input.html,
    ...(input.text && { text: input.text }),
    ...(input.replyTo && { reply_to: input.replyTo }),
    ...(input.tags && { tags: input.tags }),
  }
}

async function postResend(input: SendEmailInput, key: string) {
  return fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      ...(input.idempotencyKey && { 'Idempotency-Key': input.idempotencyKey }),
    },
    body: JSON.stringify(buildResendBody(input)),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
}

export async function sendEmail(input: SendEmailInput): Promise<boolean> {
  const key = process.env.RESEND_API_KEY
  if (!key) return false
  const res = await postResend(input, key)
  if (!res.ok) throw new Error(`resend ${res.status}`)
  return true
}

export type SendEmailWithIdResult =
  | { ok: true; id: string; replayed: boolean }
  | {
      ok: false
      /** null = 키 없음·타임아웃·네트워크 오류 */
      status: number | null
      /** Resend 오류 name(예: invalid_idempotent_request) */
      code: string | null
    }

/** 발송 id·상태 코드를 돌려주는 변형 — 던지지 않고 결과를 분류할 수 있게 한다. 기존 sendEmail 동작은 그대로. */
export async function sendEmailWithId(
  input: SendEmailInput,
  apiKey: string | undefined = process.env.RESEND_API_KEY
): Promise<SendEmailWithIdResult> {
  const key = apiKey
  if (!key) return { ok: false, status: null, code: 'no_api_key' }
  let res: Response
  try {
    res = await postResend(input, key)
  } catch {
    return { ok: false, status: null, code: null } // 타임아웃·네트워크 — 원 오류 메시지는 버린다
  }
  const json = (await res.json().catch(() => null)) as { id?: unknown; name?: unknown } | null
  if (res.ok) {
    if (typeof json?.id !== 'string' || !json.id) return { ok: false, status: null, code: null }
    return { ok: true, id: json.id, replayed: res.headers.get('idempotent-replayed') === 'true' }
  }
  return { ok: false, status: res.status, code: typeof json?.name === 'string' ? json.name : null }
}
