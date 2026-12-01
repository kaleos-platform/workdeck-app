/** FAQ 답변 턴 서명 — 접수 때 서버가 "서버가 낸 답"인지 검증한다. 키는 INQUIRY_HMAC_KEY 에서 HKDF 파생. */
import crypto from 'node:crypto'
import { INQUIRY_HMAC_ENV } from '@/lib/inquiry/pii'

export const FAQ_TURN_MAX_AGE_MS = 2 * 60 * 60 * 1000

function turnKey(): Buffer {
  const root = Buffer.from(process.env[INQUIRY_HMAC_ENV] ?? '', 'hex')
  if (root.length < 32)
    throw new Error(`${INQUIRY_HMAC_ENV} 가 설정되지 않았거나 32바이트 미만입니다`)
  return Buffer.from(crypto.hkdfSync('sha256', root, Buffer.alloc(0), 'inquiry-faq-turn', 32))
}

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex')

const mac = (formUuid: string, chatId: string, issuedAt: number, q: string, a: string) =>
  crypto
    .createHmac('sha256', turnKey())
    .update(`${formUuid}:${chatId}:${issuedAt}:${sha(q)}:${sha(a)}`)
    .digest('hex')

export function signFaqTurn(
  formUuid: string,
  chatId: string,
  q: string,
  a: string,
  issuedAt: number = Date.now()
): string {
  return `${issuedAt}.${mac(formUuid, chatId, issuedAt, q, a)}`
}

export function verifyFaqTurn(
  formUuid: string,
  chatId: string,
  turn: { q: string; a: string; sig: string },
  now: number = Date.now()
): boolean {
  const [ts, hex, extra] = (turn.sig ?? '').split('.')
  const issuedAt = Number(ts)
  if (!ts || !hex || extra !== undefined || !Number.isSafeInteger(issuedAt)) return false
  const age = now - issuedAt
  if (age < 0 || age > FAQ_TURN_MAX_AGE_MS) return false
  const expected = Buffer.from(mac(formUuid, chatId, issuedAt, turn.q, turn.a), 'hex')
  const given = Buffer.from(hex, 'hex')
  return given.length === expected.length && crypto.timingSafeEqual(given, expected)
}
