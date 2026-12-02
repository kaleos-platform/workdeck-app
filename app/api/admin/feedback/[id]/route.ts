import { NextResponse } from 'next/server'
import { requireAdminPermission, writeAuditLog } from '@/lib/admin/auth'
import { errorResponse } from '@/lib/api-helpers'
import { adminUpdateSchema, nextClosedAt } from '@/lib/feedback/policy'
import { prisma } from '@/lib/prisma'

// PATCH /api/admin/feedback/[id] — 의견 상태·메모 변경
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminPermission('FEEDBACK')
  if (!auth.ok) return auth.response

  const { id } = await params
  const parsed = adminUpdateSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success || (parsed.data.status === undefined && parsed.data.memo === undefined))
    return errorResponse('잘못된 요청입니다', 400)
  const { status, memo } = parsed.data

  const feedback = await prisma.$transaction(async (tx) => {
    // 답변 발송의 완료 전환과 겹치지 않게 의견 행을 잠근 뒤 현재 상태를 읽는다
    await tx.$queryRaw`SELECT id FROM "UserFeedback" WHERE id = ${id} FOR UPDATE`
    const current = await tx.userFeedback.findUnique({
      where: { id },
      select: { status: true, closedAt: true },
    })
    if (!current) return null
    const updated = await tx.userFeedback.update({
      where: { id },
      data: {
        status,
        memo,
        // 메모만 바꿀 땐 closedAt을 쓰지 않는다(동시 상태 변경 덮어쓰기 방지)
        ...(status !== undefined && {
          closedAt: nextClosedAt(current.status, status, current.closedAt, new Date()),
        }),
      },
    })
    await writeAuditLog(
      auth.user.id,
      'userFeedback.update',
      'userFeedback',
      id,
      { status, memoChanged: memo !== undefined },
      tx
    )
    return updated
  })
  if (!feedback) return errorResponse('의견을 찾을 수 없습니다', 404)
  return NextResponse.json(feedback)
}
