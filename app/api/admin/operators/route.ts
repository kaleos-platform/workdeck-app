import { NextResponse } from 'next/server'
import { requireAdminPermission } from '@/lib/admin/auth'
import { addOperator, listOperators } from '@/lib/admin/operators'
import { operatorResultResponse } from '@/lib/admin/operator-response'
import { errorResponse } from '@/lib/api-helpers'
import { addOperatorSchema } from '@/lib/validations/admin-operators'
import type { AdminPermission } from '@/lib/admin/permissions'

// GET /api/admin/operators — 운영자 목록
export async function GET() {
  const auth = await requireAdminPermission('OPERATORS')
  if (!auth.ok) return auth.response
  return NextResponse.json({ operators: await listOperators() })
}

// POST /api/admin/operators — { email, permissions }
export async function POST(request: Request) {
  const auth = await requireAdminPermission('OPERATORS')
  if (!auth.ok) return auth.response

  const parsed = addOperatorSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return errorResponse('요청 본문이 올바르지 않습니다', 400, { issues: parsed.error.issues })
  }
  const result = await addOperator(auth.user.id, {
    email: parsed.data.email,
    permissions: parsed.data.permissions as AdminPermission[],
  })
  return operatorResultResponse(result)
}
