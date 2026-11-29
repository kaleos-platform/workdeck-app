/**
 * 문의 연락처 PII — 이름·이메일·전화는 field-crypto 'pii' 키로 암호화(채용·배송과 같은 공용 유틸),
 * 재문의 조회용 이메일 해시는 INQUIRY_HMAC_KEY 로 분리한다(채용 키와 교체·유출 범위를 엮지 않는다).
 * 연락처·본문은 로그에 남기지 않는다.
 */
import { encryptPii, decryptPii } from '@/lib/del/encryption'
import { hmacBlindIndex } from '@/lib/crypto/blind-index'

export const INQUIRY_HMAC_ENV = 'INQUIRY_HMAC_KEY'

export function normalizeInquiryEmail(email: string): string {
  return email.trim().toLowerCase()
}

export function inquiryHmac(value: string): string {
  return hmacBlindIndex(INQUIRY_HMAC_ENV, value)
}

export type InquiryContactColumns = {
  contactNameEnc: string
  contactNameIv: string
  contactEmailEnc: string
  contactEmailIv: string
  contactPhoneEnc: string | null
  contactPhoneIv: string | null
  contactEmailHash: string
}

export function buildInquiryContact(input: {
  name: string
  email: string
  phone?: string | null
}): InquiryContactColumns {
  const email = normalizeInquiryEmail(input.email)
  const name = encryptPii(input.name.trim())
  const mail = encryptPii(email)
  const phoneRaw = input.phone?.trim()
  const phone = phoneRaw ? encryptPii(phoneRaw) : null
  return {
    contactNameEnc: name.encrypted,
    contactNameIv: name.iv,
    contactEmailEnc: mail.encrypted,
    contactEmailIv: mail.iv,
    contactPhoneEnc: phone?.encrypted ?? null,
    contactPhoneIv: phone?.iv ?? null,
    contactEmailHash: inquiryHmac(email),
  }
}

/** enc/iv 컬럼에서 평문 복원 — 서버 전용(원문 만료 후 null 이면 null) */
export function decryptInquiryContact(row: {
  contactNameEnc: string | null
  contactNameIv: string | null
  contactEmailEnc: string | null
  contactEmailIv: string | null
  contactPhoneEnc: string | null
  contactPhoneIv: string | null
}): { name: string | null; email: string | null; phone: string | null } {
  const dec = (enc: string | null, iv: string | null) => (enc && iv ? decryptPii(enc, iv) : null)
  return {
    name: dec(row.contactNameEnc, row.contactNameIv),
    email: dec(row.contactEmailEnc, row.contactEmailIv),
    phone: dec(row.contactPhoneEnc, row.contactPhoneIv),
  }
}
