import { NextResponse } from 'next/server'
import { requireAdminPermission } from '@/lib/admin/auth'
import { errorResponse } from '@/lib/api-helpers'
import { restoreWithdrawal, WithdrawalError } from '@/lib/account/withdrawal'

// POST /api/admin/users/[id]/withdrawal/restore — 탈퇴 유예 중인 계정 복구(고객이 cs@ 로 요청한 건)
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminPermission('USERS')
  if (!auth.ok) return auth.response
  const { id } = await params
  try {
    await restoreWithdrawal(id, auth.user.id)
  } catch (err) {
    if (err instanceof WithdrawalError && err.code === 'NOT_WITHDRAWN')
      return errorResponse('탈퇴 유예 중인 계정이 아닙니다(이미 복구됐거나 삭제가 승인됨)', 409)
    if (err instanceof WithdrawalError && err.code === 'AUTH')
      return errorResponse('로그인 차단을 풀지 못했습니다. 잠시 후 다시 시도하세요.', 503)
    throw err
  }
  return NextResponse.json({ ok: true })
}
