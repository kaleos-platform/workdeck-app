/** 로그인 고객 확인 서명값의 payload 스키마·디코드. 클라이언트 안전(node crypto 금지). */
import { z } from 'zod'

export const IDENTITY_TOKEN_MAX_LEN = 2048
export const IDENTITY_MAX_LIFETIME_SEC = 3600
export const IDENTITY_SKEW_SEC = 60

const short = z.string().max(100)

export const identityClaimsSchema = z.object({
  v: z.literal(1),
  uid: z.string().min(1).max(100),
  email: z.string().trim().toLowerCase().pipe(z.email()).optional(),
  name: short.optional(),
  account: short.optional(),
  accountId: short.optional(),
  page: z
    .string()
    .max(300)
    .refine((v) => !/[?#]/.test(v))
    .optional(),
  iat: z.number(),
  exp: z.number(),
})

export type IdentityClaims = z.infer<typeof identityClaimsSchema>

/** payload(첫 조각)를 JSON 으로 읽는다. 깨지면 undefined. */
export function parseIdentityPayload(payloadPart: string): unknown {
  try {
    const bin = atob(payloadPart.replace(/-/g, '+').replace(/_/g, '/'))
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))
    )
  } catch {
    return undefined
  }
}

/** 서명 확인 없이 payload 만 읽는다. 화면 표시용. */
export function decodeIdentityClaims(token: string): IdentityClaims | null {
  if (token.length > IDENTITY_TOKEN_MAX_LEN) return null
  const parts = token.split('.')
  if (parts.length !== 2) return null
  const parsed = identityClaimsSchema.safeParse(parseIdentityPayload(parts[0]))
  return parsed.success ? parsed.data : null
}
