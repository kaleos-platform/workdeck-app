import { NextResponse } from 'next/server'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { getUser } from '@/hooks/use-user'
import { errorResponse } from '@/lib/api-helpers'
import { requireAal2, requireFreshAal2 } from '@/lib/auth/mfa'
import { createClient } from '@/lib/supabase/server'
import { checkRateLimit } from '@/lib/hiring/applications'
import { prisma } from '@/lib/prisma'
import { getSupabaseAdminClient } from '@/lib/supabase/admin'

/**
 * 계정 설정 비밀번호 변경. 계획: docs/superpowers/plans/2026-12-16-password-change-current.md
 * - 비밀번호가 있는 계정은 현재 비밀번호 확인 후 변경, 없는 계정(Google 전용·초대 후 미설정)은 바로 설정.
 * - 2단계 인증 필수 계정·운영자는 코드 인증(aal2)도 요구. 필수가 아니면 인증 앱이 있어도 묻지 않는다(에디 결정 12-16)
 *   — Supabase 는 인증 앱이 있으면 본인 세션 변경에 aal2 를 요구하므로 관리자 API 로 바꾼다.
 * - 관리자 API 변경은 이 계정의 모든 세션을 끊는다(dev 실측) — 화면은 다시 로그인으로 보낸다.
 * ponytail: Supabase Auth 에 직접 요청하는 경로는 막지 못한다(프로젝트 설정 「현재 비밀번호 요구」 후속).
 */

const bodySchema = z.object({
  currentPassword: z.string().max(200).optional(),
  // bcrypt 는 72바이트까지만 쓴다
  newPassword: z
    .string()
    .min(8)
    .refine((v) => Buffer.byteLength(v, 'utf8') <= 72),
})

// 사용자가 고칠 수 없는 값(auth.users)으로 비밀번호 보유 여부를 본다.
// pending: 초대 흐름이 임의 비밀번호로 바꿔 둔 계정 — 본인이 현재 비밀번호를 모른다. 표시는 그 비밀번호의 지문이라
// 비밀번호가 바뀌면(재설정 등) 더는 맞지 않는다. app_metadata 는 관리자만 쓴다.
async function passwordState(userId: string): Promise<{ has: boolean; pending: boolean }> {
  const rows = await prisma.$queryRaw<{ has: boolean; pending: boolean | null }[]>`
    SELECT (encrypted_password IS NOT NULL AND encrypted_password <> '') AS has,
           (raw_app_meta_data->>'password_pending')
             = encode(sha256(convert_to(encrypted_password, 'UTF8')), 'hex') AS pending
    FROM auth.users WHERE id = ${userId}::uuid`
  return { has: rows[0]?.has ?? false, pending: rows[0]?.pending ?? false }
}

type Verify = 'ok' | 'wrong' | 'limited' | 'error'

// 세션을 저장하지 않는 별도 클라이언트로 로그인해 확인하고, 만들어진 세션은 바로 폐기한다.
async function verifyCurrentPassword(
  userId: string,
  email: string,
  password: string
): Promise<Verify> {
  const client = createSupabaseClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }
  )
  const { data, error } = await client.auth.signInWithPassword({ email, password })
  try {
    if (!error && data.session && data.user?.id === userId) return 'ok'
    if (error?.status === 429) return 'limited'
    if (error?.code === 'invalid_credentials') return 'wrong'
    return 'error'
  } finally {
    if (data?.session)
      await client.auth.signOut({ scope: 'local' }).catch(() => {
        console.error('[account/password] 확인용 세션 폐기 실패') // 토큰은 남기지 않는다
      })
  }
}

// GET — 현재 비밀번호 입력칸을 보일지
export async function GET() {
  const user = await getUser()
  if (!user) return errorResponse('로그인이 필요합니다', 401)
  const { has, pending } = await passwordState(user.id)
  return NextResponse.json({ hasPassword: has && !pending })
}

// POST — { currentPassword?, newPassword }
export async function POST(request: Request) {
  const user = await getUser()
  if (!user?.email) return errorResponse('로그인이 필요합니다', 401)

  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success)
    return errorResponse('새 비밀번호는 8자 이상(72바이트 이하)으로 입력하세요', 400)

  // 코드 인증을 비밀번호 확인보다 먼저 — 재전송 때 확인용 로그인이 두 번 생기지 않게.
  const mfa = await requireAal2()
  if (mfa) return mfa

  if (!checkRateLimit(`pw-change:${user.id}`))
    return errorResponse('시도가 너무 많습니다. 잠시 후 다시 시도해 주세요', 429)

  const { has: hasPw, pending } = await passwordState(user.id)
  if (!hasPw || pending) {
    // 비밀번호 없는 계정에 인증 앱이 있으면 코드 인증 — Supabase 본인 변경(aal2 요구)보다 약해지지 않게.
    const { data } = await (await createClient()).auth.mfa.getAuthenticatorAssuranceLevel()
    if (data?.nextLevel === 'aal2') {
      const fresh = await requireFreshAal2()
      if (fresh) return fresh
    }
  } else {
    if (!parsed.data.currentPassword) return errorResponse('현재 비밀번호를 입력하세요', 400)
    const verified = await verifyCurrentPassword(user.id, user.email, parsed.data.currentPassword)
    if (verified === 'wrong') return errorResponse('현재 비밀번호가 맞지 않습니다', 400)
    if (verified === 'limited')
      return errorResponse('시도가 너무 많습니다. 잠시 후 다시 시도해 주세요', 429)
    if (verified === 'error')
      return errorResponse('비밀번호를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요', 503)
  }

  const { error } = await getSupabaseAdminClient().auth.admin.updateUserById(user.id, {
    password: parsed.data.newPassword,
    user_metadata: { password_set: true },
    ...(pending && { app_metadata: { password_pending: null } }),
  })
  if (error) {
    if (error.code === 'weak_password' || error.code === 'same_password')
      return errorResponse(
        error.code === 'same_password'
          ? '지금과 다른 비밀번호를 입력하세요'
          : '더 안전한 비밀번호를 입력하세요',
        400
      )
    console.error('[account/password] 변경 실패', { code: error.code, status: error.status })
    return errorResponse('비밀번호를 변경하지 못했습니다. 잠시 후 다시 시도해 주세요', 503)
  }
  return NextResponse.json({ ok: true })
}
