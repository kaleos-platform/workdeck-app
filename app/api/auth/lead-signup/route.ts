import { NextRequest, NextResponse } from 'next/server'
import * as Sentry from '@sentry/nextjs'
import { prisma } from '@/lib/prisma'
import { checkRateLimit } from '@/lib/hiring/applications'
import { publicRequestKey } from '@/lib/hiring/public-request'
import {
  ensureSignupUser,
  isInstantSignupEnabled,
  leadSignupSource,
  verifyLeadToken,
} from '@/lib/marketing/lead-signup'
import {
  createVerifiedAuthUser,
  deleteAuthUser,
  emailSignupState,
} from '@/lib/marketing/lead-auth-user'
import { leadSignupSchema } from '@/lib/validations/auth'

// 가입 링크(v2)로 들어온 리드는 이메일 소유가 확인된 것으로 보고 인증 메일 없이 가입시킨다.
// 비밀번호·토큰·이메일은 로그·감사 기록·Sentry 에 남기지 않는다(오류는 status/code 만).
const fail = (code: string, status: number) => NextResponse.json({ ok: false, code }, { status })

export async function POST(req: NextRequest) {
  if (!checkRateLimit(`lead-signup:${publicRequestKey(req)}`)) return fail('RATE_LIMITED', 429)
  if (!isInstantSignupEnabled()) return fail('DISABLED', 400)

  const body = await req.json().catch(() => null)
  const parsed = leadSignupSchema.safeParse(body)
  if (!parsed.success) return fail('INVALID_INPUT', 400)
  const { token, password, name } = parsed.data

  let verified: Awaited<ReturnType<typeof verifyLeadToken>>
  try {
    verified = await verifyLeadToken(token)
  } catch {
    return fail('FAILED', 500)
  }
  if (!verified || verified.version !== 2) return fail('INVALID', 400)
  const { lead } = verified
  if (!checkRateLimit(`lead-signup-lead:${lead.id}`)) return fail('RATE_LIMITED', 429)
  if (verified.expired) return fail('EXPIRED', 400)

  const email = lead.email.trim().toLowerCase()
  try {
    const state = await emailSignupState(email)
    if (state === 'JOINED') return fail('ALREADY_JOINED', 409)
    // 미인증 기존 사용자는 갱신하지 않는다(동시 요청끼리 비밀번호 덮어쓰기·부분 실패 방지) — 인증 메일 흐름으로
    if (state === 'UNCONFIRMED') return fail('NEEDS_EMAIL_CONFIRM', 409)
  } catch {
    return fail('FAILED', 500)
  }

  // Supabase 관리자 HTTP 호출은 Prisma 트랜잭션·advisory lock 밖에서 한다.
  const created = await createVerifiedAuthUser({
    email,
    password,
    userMetadata: { ...(name && { name }), signup_source: leadSignupSource(lead) },
  }).catch(() => ({ ok: false as const, code: 'FAILED' as const }))
  if (!created.ok) {
    if (created.code === 'EMAIL_EXISTS') return fail('ALREADY_JOINED', 409)
    if (created.code === 'WEAK_PASSWORD') return fail('WEAK_PASSWORD', 400)
    return fail('FAILED', 500)
  }

  try {
    await prisma.$transaction((tx) =>
      ensureSignupUser(
        tx,
        { id: created.id, email, name: name ?? null },
        { fallbackSource: leadSignupSource(lead) }
      )
    )
  } catch {
    // 응답만 실패하고 트랜잭션은 커밋됐을 수 있다 — 확인되면 성공이고, 확인 불가(null)면 지우지 않는다.
    const committed = await prisma.user
      .findUnique({ where: { id: created.id }, select: { id: true } })
      .then(
        (u) => Boolean(u),
        () => null
      )
    if (committed) return NextResponse.json({ ok: true })
    // 방금 만든 사용자만 지운다. 지우지 못하면 수동 정리 대상이라 id 만 Sentry 로 보낸다.
    const removed = committed === false && (await deleteAuthUser(created.id).catch(() => false))
    if (!removed) {
      Sentry.withScope((scope) => {
        scope.setUser({ id: created.id })
        Sentry.captureMessage('lead-signup: 보상 삭제 실패 — auth 사용자 수동 정리 필요')
      })
    }
    return fail('FAILED', 500)
  }
  return NextResponse.json({ ok: true })
}
