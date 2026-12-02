import 'server-only'
import { prisma } from '@/lib/prisma'
import { getSupabaseAdminClient } from '@/lib/supabase/admin'

type AuthUserRow = { id: string; confirmed: boolean }

/** auth.users 읽기 전용 조회(관리자 API 에 이메일 조회가 없다). 이메일은 파라미터로 바인딩한다. */
export async function findAuthUserByEmail(email: string): Promise<AuthUserRow | null> {
  const rows = await prisma.$queryRaw<AuthUserRow[]>`
    SELECT id::text AS id, (email_confirmed_at IS NOT NULL) AS confirmed
    FROM auth.users WHERE lower(email) = ${email.trim().toLowerCase()} LIMIT 1`
  return rows[0] ?? null
}

/**
 * 가입 상태: Prisma User 가 있거나 auth.users 에 이메일 확인된 사용자가 있으면 JOINED,
 * 확인 안 된 auth 사용자만 있으면 UNCONFIRMED. auth 조회는 한 번만 한다.
 */
export async function emailSignupState(email: string): Promise<'JOINED' | 'UNCONFIRMED' | 'NONE'> {
  const user = await prisma.user.findFirst({
    where: { email: { equals: email.trim().toLowerCase(), mode: 'insensitive' } },
    select: { id: true },
  })
  if (user) return 'JOINED'
  const auth = await findAuthUserByEmail(email)
  if (!auth) return 'NONE'
  return auth.confirmed ? 'JOINED' : 'UNCONFIRMED'
}

export async function isEmailJoined(email: string) {
  return (await emailSignupState(email)) === 'JOINED'
}

export type CreateVerifiedUserResult =
  | { ok: true; id: string }
  | { ok: false; code: 'EMAIL_EXISTS' | 'WEAK_PASSWORD' | 'FAILED' }

/** 이메일 인증 완료 상태로 새 사용자를 만든다. 기존 사용자는 절대 갱신하지 않는다. */
export async function createVerifiedAuthUser(input: {
  email: string
  password: string
  userMetadata: Record<string, unknown>
}): Promise<CreateVerifiedUserResult> {
  const { data, error } = await getSupabaseAdminClient().auth.admin.createUser({
    email: input.email,
    password: input.password,
    email_confirm: true,
    user_metadata: input.userMetadata,
  })
  if (error || !data.user) {
    const code = (error as { code?: string } | null)?.code
    if (code === 'email_exists' || code === 'user_already_exists')
      return { ok: false, code: 'EMAIL_EXISTS' }
    if (code === 'weak_password') return { ok: false, code: 'WEAK_PASSWORD' }
    return { ok: false, code: 'FAILED' }
  }
  return { ok: true, id: data.user.id }
}

export async function deleteAuthUser(id: string) {
  const { error } = await getSupabaseAdminClient().auth.admin.deleteUser(id)
  return !error
}
