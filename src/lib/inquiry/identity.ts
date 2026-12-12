/** 로그인 고객 확인 서명값 — 서버 전용(node crypto). 형식: base64url(JSON).base64url(HMAC-SHA256). */
import crypto from 'node:crypto'
import { decryptField } from '@/lib/crypto/field-crypto'
import { prisma } from '@/lib/prisma'
import {
  IDENTITY_MAX_LIFETIME_SEC,
  IDENTITY_SKEW_SEC,
  IDENTITY_TOKEN_MAX_LEN,
  identityClaimsSchema,
  parseIdentityPayload,
  type IdentityClaims,
} from '@/lib/inquiry/identity-claims'

export type IdentityVerifyResult =
  | { ok: true; claims: IdentityClaims }
  | {
      ok: false
      reason: 'format' | 'signature' | 'expired' | 'not_yet_valid' | 'lifetime' | 'claims'
    }

const mac = (payloadPart: string, secret: string) =>
  crypto.createHmac('sha256', secret).update(payloadPart).digest()

export const generateIdentitySecret = (): string => crypto.randomBytes(32).toString('base64url')

export function signInquiryIdentity(claims: IdentityClaims, secret: string): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
  return `${payload}.${mac(payload, secret).toString('base64url')}`
}

export function verifyInquiryIdentity(
  token: string,
  secret: string,
  nowMs: number
): IdentityVerifyResult {
  if (token.length > IDENTITY_TOKEN_MAX_LEN) return { ok: false, reason: 'format' }
  const parts = token.split('.')
  if (parts.length !== 2) return { ok: false, reason: 'format' }
  const [payloadPart, sigPart] = parts
  const raw = parseIdentityPayload(payloadPart)
  if (raw === undefined) return { ok: false, reason: 'format' }

  const given = Buffer.from(sigPart, 'base64url')
  const expected = mac(payloadPart, secret)
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected))
    return { ok: false, reason: 'signature' }

  const parsed = identityClaimsSchema.safeParse(raw)
  if (!parsed.success) return { ok: false, reason: 'claims' }
  const claims = parsed.data

  const nowSec = nowMs / 1000
  if (claims.exp - claims.iat > IDENTITY_MAX_LIFETIME_SEC) return { ok: false, reason: 'lifetime' }
  if (claims.exp + IDENTITY_SKEW_SEC < nowSec) return { ok: false, reason: 'expired' }
  if (claims.iat - IDENTITY_SKEW_SEC > nowSec) return { ok: false, reason: 'not_yet_valid' }
  return { ok: true, claims }
}

/** 폼의 서명 키(복호화). 키가 없거나 풀 수 없으면 null — 확인되지 않은 문의로 취급한다. */
export async function loadFormIdentitySecret(formId: string): Promise<string | null> {
  const row = await prisma.inquiryForm.findUnique({
    where: { id: formId },
    select: { identitySecretEnc: true, identitySecretIv: true },
  })
  if (!row?.identitySecretEnc || !row.identitySecretIv) return null
  try {
    return decryptField('space-secret', row.identitySecretEnc, row.identitySecretIv)
  } catch {
    return null
  }
}

/** 관리 화면용 폼 응답 — 암호문 칸을 빼고 identityEnabled 만 남긴다. */
export function toAdminFormView<
  T extends { identitySecretEnc: string | null; identitySecretIv: string | null },
>(form: T) {
  const { identitySecretEnc, identitySecretIv, ...rest } = form
  return { ...rest, identityEnabled: !!identitySecretEnc && !!identitySecretIv }
}
