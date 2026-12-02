import 'server-only'
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto'
import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { buildAppUrl } from '@/lib/domain'
import { sanitizeSignupSource } from './signup-source'

type LeadClient = Pick<Prisma.TransactionClient, 'marketingLead'>
const emailWhere = (email: string) => ({
  equals: email.trim().toLowerCase(),
  mode: 'insensitive' as const,
})

export function isLeadGateEnabled() {
  return process.env.SIGNUP_REQUIRES_LEAD !== 'off'
}

export class SignupNotAllowedError extends Error {
  constructor() {
    super('도입 문의에 남긴 이메일로 가입해 주세요')
    this.name = 'SignupNotAllowedError'
  }
}

export async function findSignupLead(email: string, tx: LeadClient = prisma) {
  if (!email.trim()) return null
  return tx.marketingLead.findFirst({
    where: { email: emailWhere(email), status: { not: 'DROPPED' } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  })
}

export function leadSignupSource(lead: { utm: unknown; referrer: string | null; createdAt: Date }) {
  const utm = lead.utm && typeof lead.utm === 'object' && !Array.isArray(lead.utm) ? lead.utm : {}
  return sanitizeSignupSource({
    ...utm,
    referrer: lead.referrer,
    landing: 'lead',
    at: lead.createdAt.toISOString(),
  })!
}

export async function markLeadsConverted(email: string, tx: LeadClient) {
  return tx.marketingLead.updateMany({
    where: { email: emailWhere(email), status: { in: ['NEW', 'CONTACTED'] } },
    data: { status: 'CONVERTED' },
  })
}

// 루트는 v1 키(ENCRYPTION_KEY_V1). v0 ENCRYPTION_KEY 는 운영에서 폐기됐다(field-crypto.ts 머리 주석).
// HKDF info 로 필드 암호화 키(workdeck:field:*)와 분리한다 — 루트가 유출되면 둘 다 영향받는다.
// ponytail: 토큰에 kid 자리가 없어 k1 고정. 루트 교체(k2) 때 나간 링크는 무효 — 필요하면 토큰에 kid 추가.
function tokenKey(info: string) {
  const hex = process.env.ENCRYPTION_KEY_V1
  if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) {
    throw new Error('ENCRYPTION_KEY_V1 이 없거나 32바이트(64자 hex)가 아닙니다')
  }
  return Buffer.from(hkdfSync('sha256', Buffer.from(hex, 'hex'), '', info, 32))
}

// v1: `<leadId>.<sig>` — 유효기간 없음(바로 가입 불가, 인증 메일 흐름만). v2: `<leadId>.<iat>.<sig>`.
function tokenSignature(leadId: string) {
  return createHmac('sha256', tokenKey('workdeck:lead-signup:v1'))
    .update(leadId)
    .digest('base64url')
}

const KST_OFFSET_MS = 9 * 60 * 60 * 1000
const DAY_SEC = 24 * 60 * 60
export const LEAD_LINK_TTL_SEC = 14 * DAY_SEC

/** 해당 시각이 속한 KST 날짜의 자정(Unix 초). */
export function kstMidnightSec(at: Date) {
  return (
    (Math.floor((at.getTime() + KST_OFFSET_MS) / 86_400_000) * 86_400_000 - KST_OFFSET_MS) / 1000
  )
}

const normalizeEmail = (email: string) => email.trim().toLowerCase()

// 서명 입력에 DB 의 현재 리드 이메일을 넣어, 이메일이 바뀐 리드의 이전 링크를 무효로 만든다.
function tokenSignatureV2(leadId: string, iat: number, email: string) {
  return createHmac('sha256', tokenKey('workdeck:lead-signup:v2'))
    .update(`${leadId}.${iat}.${normalizeEmail(email)}`)
    .digest('base64url')
}

export function signLeadToken(leadId: string) {
  return `${leadId}.${tokenSignature(leadId)}`
}

export function signLeadTokenV2(lead: { id: string; email: string }, now = new Date()) {
  const iat = kstMidnightSec(now)
  return `${lead.id}.${iat}.${tokenSignatureV2(lead.id, iat, lead.email)}`
}

export function leadSignupUrl(
  lead: { id: string; email: string },
  redirectTo?: string,
  now = new Date()
) {
  const params = new URLSearchParams({ lead: signLeadTokenV2(lead, now) })
  if (redirectTo) params.set('redirectTo', redirectTo)
  return buildAppUrl(`/signup?${params}`)
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/**
 * 서명·종료 여부를 확인한다. 서명 오류·형식 오류·리드 없음·DROPPED 는 null.
 * v2 는 같은 이메일 활성 리드들의 최근 재발송(invitedAt) KST 자정보다 이른 발급분을 폐기(expired+revoked)한다.
 */
export async function verifyLeadToken(token: string) {
  const v2 = /^([a-zA-Z0-9_-]{1,128})\.(\d{10})\.([a-zA-Z0-9_-]{43})$/.exec(token)
  const v1 = v2 ? null : /^([a-zA-Z0-9_-]{1,128})\.([a-zA-Z0-9_-]{43})$/.exec(token)
  if (!v2 && !v1) return null
  const leadId = (v2 ?? v1)![1]
  try {
    tokenKey('workdeck:lead-signup:v1') // 키 없으면 DB 조회 전에 무효 처리
    if (v1 && !safeEqual(tokenSignature(leadId), v1[2])) return null
  } catch {
    return null
  }
  const lead = await prisma.marketingLead.findUnique({ where: { id: leadId } })
  if (!lead || lead.status === 'DROPPED') return null
  if (v1) return { lead, version: 1 as const, expired: false }
  const iat = Number(v2![2])
  if (!safeEqual(tokenSignatureV2(leadId, iat, lead.email), v2![3])) return null
  const latest = await prisma.marketingLead.aggregate({
    where: { email: emailWhere(lead.email), status: { not: 'DROPPED' } },
    _max: { invitedAt: true },
  })
  const invitedAt = latest._max.invitedAt
  // 폐기된(서명은 유효한) 링크는 만료와 같이 취급해 「새 링크 받기」 화면을 보여 준다.
  if (invitedAt && iat < kstMidnightSec(invitedAt)) {
    return { lead, version: 2 as const, expired: true, revoked: true }
  }
  return {
    lead,
    version: 2 as const,
    expired: Date.now() / 1000 > iat + LEAD_LINK_TTL_SEC,
    revoked: false,
  }
}

/** 긴급 차단: LEAD_INSTANT_SIGNUP=off 면 바로 가입 API 를 닫고 v2 링크도 인증 메일 폼으로 보낸다. */
export function isInstantSignupEnabled() {
  return process.env.LEAD_INSTANT_SIGNUP !== 'off'
}

/** User 생성과 리드 전환은 호출 측 트랜잭션에서 함께 처리한다. */
export async function ensureSignupUser(
  tx: Prisma.TransactionClient,
  user: { id: string; email?: string | null; name?: string | null },
  options: {
    invitation?: boolean
    deferWithoutLead?: boolean
    fallbackSource?: Prisma.InputJsonValue | null
  } = {}
): Promise<{ id: string } | null> {
  // OAuth·초대·초기 설정이 동시에 들어와도 User를 한 번만 만들고 최초 출처를 보존한다.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${user.id}))`
  const existing = await tx.user.findUnique({
    where: { id: user.id },
    select: { id: true, email: true },
  })
  const email = user.email?.trim().toLowerCase() ?? ''
  if (existing) {
    const authEmail = user.email ?? ''
    if (existing.email !== authEmail)
      await tx.user.update({ where: { id: user.id }, data: { email: authEmail } })
    return { id: existing.id }
  }
  const lead = await findSignupLead(email, tx)
  if (!lead && isLeadGateEnabled() && !options.invitation) {
    if (options.deferWithoutLead) return null
    throw new SignupNotAllowedError()
  }
  const created = await tx.user.create({
    data: {
      id: user.id,
      email,
      name: user.name ?? null,
      signupSource: lead
        ? leadSignupSource(lead)
        : options.invitation
          ? { utm_source: 'invite' }
          : (options.fallbackSource ?? undefined),
    },
    select: { id: true },
  })
  if (lead) await markLeadsConverted(email, tx)
  return created
}
