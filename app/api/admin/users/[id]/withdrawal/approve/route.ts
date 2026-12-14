import { NextResponse } from 'next/server'
import { requireAdminPermission } from '@/lib/admin/auth'
import { errorResponse } from '@/lib/api-helpers'
import { approveWithdrawalPurge, WithdrawalError } from '@/lib/account/withdrawal'
import { blockedResponse } from '@/lib/admin/deletion-response'
import { prisma } from '@/lib/prisma'

// POST /api/admin/users/[id]/withdrawal/approve — { email } 유예 30일 지난 탈퇴 계정 삭제 승인
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminPermission('USERS')
  if (!auth.ok) return auth.response
  const { id } = await params

  const body = (await request.json().catch(() => null)) as { email?: unknown } | null
  const target = await prisma.user.findUnique({ where: { id }, select: { email: true } })
  if (!target) return errorResponse('사용자를 찾을 수 없습니다', 404)
  if (typeof body?.email !== 'string' || body.email.trim().toLowerCase() !== target.email.toLowerCase())
    return errorResponse('확인용 이메일이 일치하지 않습니다', 400)

  let result
  try {
    result = await approveWithdrawalPurge(id, auth.user.id)
  } catch (err) {
    if (err instanceof WithdrawalError && err.code === 'NOT_DUE')
      return errorResponse('탈퇴 신청 후 30일이 지나지 않았거나 유예 중인 계정이 아닙니다', 409)
    throw err
  }
  if (result.status === 'BLOCKED') return blockedResponse(result.block)
  if (result.status === 'BUSY' || (result.status === 'PENDING' && result.stage === 'APPROVED'))
    return errorResponse('삭제를 처리하지 못했습니다. 잠시 후 자동으로 다시 시도합니다.', 503)
  return NextResponse.json({
    ok: true,
    deletedSpaceIds: result.soloSpaceIds,
    cleanupPending: result.status === 'PENDING' ? result.stage : null,
  })
}
