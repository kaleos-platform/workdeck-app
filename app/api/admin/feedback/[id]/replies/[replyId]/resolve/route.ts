import { NextResponse } from 'next/server'
import { requireAdminPermission } from '@/lib/admin/auth'
import { errorResponse } from '@/lib/api-helpers'
import { replyResolveSchema } from '@/lib/feedback/policy'
import { ReplyError, resolveReply } from '@/lib/feedback/reply'

// POST /api/admin/feedback/[id]/replies/[replyId]/resolve — 결과 불명 답변 재확인·수동 확정
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; replyId: string }> }
) {
  const auth = await requireAdminPermission('FEEDBACK')
  if (!auth.ok) return auth.response

  const { id, replyId } = await params
  const parsed = replyResolveSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return errorResponse('잘못된 요청입니다', 400)

  try {
    const { action, attempt } = parsed.data
    return NextResponse.json({
      reply: await resolveReply(auth.user.id, id, replyId, action, attempt),
    })
  } catch (e) {
    if (e instanceof ReplyError) return errorResponse(e.message, e.status, { code: e.code })
    console.error('feedback reply resolve failed', e instanceof Error ? e.message : 'unknown')
    return errorResponse('답변 처리 중 오류가 발생했습니다. 결과를 확인해 주세요', 500)
  }
}
