import { requireAdminPermission } from '@/lib/admin/auth'
import { revokeOperator, updateOperatorPermissions } from '@/lib/admin/operators'
import { operatorResultResponse } from '@/lib/admin/operator-response'
import { errorResponse } from '@/lib/api-helpers'
import { updateOperatorSchema } from '@/lib/validations/admin-operators'
import type { AdminPermission } from '@/lib/admin/permissions'

// PATCH /api/admin/operators/[id] — { permissions }
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminPermission('OPERATORS')
  if (!auth.ok) return auth.response

  const { id } = await params
  const parsed = updateOperatorSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return errorResponse('요청 본문이 올바르지 않습니다', 400, { issues: parsed.error.issues })
  }
  return operatorResultResponse(
    await updateOperatorPermissions(auth.user.id, id, parsed.data.permissions as AdminPermission[])
  )
}

// DELETE /api/admin/operators/[id] — 운영자 해제
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminPermission('OPERATORS')
  if (!auth.ok) return auth.response

  const { id } = await params
  return operatorResultResponse(await revokeOperator(auth.user.id, id))
}
