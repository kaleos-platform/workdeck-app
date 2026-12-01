/**
 * 문의 폼 스팸·제한 판정 — 순수 함수(DB 없음). 판정 결과로 AI·Slack 호출 여부가 갈린다.
 *
 * - 스팸 의심(저장은 하되 SPAM_SUSPECTED, AI·Slack 없음): 함정 입력칸 채움 / 폼 렌더 후 2초 미만 제출 /
 *   서명 토큰 없음·위조·24시간 초과 / 같은 IP 가 같은 폼에 30초 안에 연속 제출
 * - IP 제한 초과는 스팸 의심이 아니라 저장하지 않고 거부한다(submit.ts)
 */
import crypto from 'node:crypto'
import { INQUIRY_HMAC_ENV } from '@/lib/inquiry/pii'

export const MIN_FILL_MS = 2_000
export const MAX_TOKEN_AGE_MS = 24 * 60 * 60 * 1000
export const CONSECUTIVE_WINDOW_MS = 30_000

export const IP_LIMIT_10MIN = 3
export const IP_LIMIT_1HOUR = 10
export const FORM_HOURLY_CAP = 60
export const FORM_DAILY_CAP = 500

export type SpamReason = 'honeypot' | 'too_fast' | 'token_invalid' | 'token_expired' | 'consecutive'

/** 이메일 blind index 와 원 키를 나눠 쓰지 않도록 토큰 서명 키는 HKDF 로 따로 파생한다 */
function tokenKey(): Buffer {
  const root = Buffer.from(process.env[INQUIRY_HMAC_ENV] ?? '', 'hex')
  if (root.length < 32)
    throw new Error(`${INQUIRY_HMAC_ENV} 가 설정되지 않았거나 32바이트 미만입니다`)
  return Buffer.from(crypto.hkdfSync('sha256', root, Buffer.alloc(0), 'inquiry-form-token', 32))
}

const tokenSignature = (formUuid: string, issuedAtMs: number) =>
  crypto.createHmac('sha256', tokenKey()).update(`${formUuid}:${issuedAtMs}`).digest('hex')

/** 폼 페이지 렌더 때 발급 — 쿠키·세션 없이 폼 uuid + 발급 시각을 서명한다 */
export function issueFormToken(formUuid: string, now: number = Date.now()): string {
  return `${now}.${tokenSignature(formUuid, now)}`
}

export function verifyFormToken(
  formUuid: string,
  token: string | undefined,
  now: number
): 'ok' | 'invalid' | 'expired' | 'too_fast' {
  const [ts, sig, extra] = (token ?? '').split('.')
  const issuedAt = Number(ts)
  if (!ts || !sig || extra !== undefined || !Number.isSafeInteger(issuedAt)) return 'invalid'
  const expected = Buffer.from(tokenSignature(formUuid, issuedAt), 'hex')
  const given = Buffer.from(sig, 'hex')
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return 'invalid'
  const age = now - issuedAt
  if (age < MIN_FILL_MS) return 'too_fast' // 미래 시각(음수)도 여기로
  if (age > MAX_TOKEN_AGE_MS) return 'expired'
  return 'ok'
}

/** 함정 입력칸·작성 시간 토큰 판정. 의심 사유가 없으면 null */
export function detectFormSpam(input: {
  formUuid: string
  website?: string
  token?: string
  now: number
}): SpamReason | null {
  if (input.website && input.website.trim() !== '') return 'honeypot'
  const verdict = verifyFormToken(input.formUuid, input.token, input.now)
  if (verdict === 'ok') return null
  return verdict === 'invalid'
    ? 'token_invalid'
    : verdict === 'expired'
      ? 'token_expired'
      : 'too_fast'
}

/** 같은 IP·같은 폼의 최근 제출 시각들로 연속 제출 여부 판정 */
export function isConsecutiveSubmit(recent: Date[], now: number): boolean {
  return recent.some((d) => now - d.getTime() < CONSECUTIVE_WINDOW_MS)
}

/** IP 제한(10분 3건·1시간 10건) 초과 여부 — recent 는 같은 IP·같은 폼의 1시간 내 저장 건 */
export function ipLimitExceeded(recent: Date[], now: number): boolean {
  const in10min = recent.filter((d) => now - d.getTime() < 10 * 60 * 1000).length
  return in10min >= IP_LIMIT_10MIN || recent.length >= IP_LIMIT_1HOUR
}
