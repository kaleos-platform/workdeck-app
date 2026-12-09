// Resend 웹훅 서명 검증(Svix 방식) — 새 의존성 없이 node:crypto.
// 서명 대상: `${svix-id}.${svix-timestamp}.${rawBody}`, 키: `whsec_` 뒤 base64, 헤더 `v1,<base64> v1,<base64>`.
import { createHmac, timingSafeEqual } from 'node:crypto'

export const WEBHOOK_TOLERANCE_SEC = 5 * 60

export function verifyResendWebhook(input: {
  secret: string
  id: string | null
  timestamp: string | null
  signature: string | null
  body: string
  nowMs?: number
}): boolean {
  const { secret, id, timestamp, signature, body } = input
  if (!id || !timestamp || !signature) return false
  const ts = Number(timestamp)
  if (!Number.isFinite(ts)) return false
  const nowSec = Math.floor((input.nowMs ?? Date.now()) / 1000)
  if (Math.abs(nowSec - ts) > WEBHOOK_TOLERANCE_SEC) return false

  const key = Buffer.from(secret.startsWith('whsec_') ? secret.slice(6) : secret, 'base64')
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest()
  for (const part of signature.split(' ')) {
    const [version, sig] = part.split(',')
    if (version !== 'v1' || !sig) continue
    const given = Buffer.from(sig, 'base64')
    if (given.length === expected.length && timingSafeEqual(given, expected)) return true
  }
  return false
}
