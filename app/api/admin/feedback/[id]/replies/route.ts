import { NextResponse } from 'next/server'
import { requireAdminPermission } from '@/lib/admin/auth'
import { errorResponse } from '@/lib/api-helpers'
import { replyInputSchema } from '@/lib/feedback/policy'
import { ReplyError, sendReply } from '@/lib/feedback/reply'

// POST /api/admin/feedback/[id]/replies — 제출자에게 답변 메일 발송
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminPermission('FEEDBACK')
  if (!auth.ok) return auth.response

  const { id } = await params
  const parsed = replyInputSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return errorResponse('잘못된 요청입니다', 400)

  try {
    return NextResponse.json({ reply: await sendReply(auth.user.id, id, parsed.data) })
  } catch (e) {
    if (e instanceof ReplyError) return errorResponse(e.message, e.status, { code: e.code })
    console.error('feedback reply failed', e instanceof Error ? e.message : 'unknown')
    return errorResponse('답변 처리 중 오류가 발생했습니다. 결과를 확인해 주세요', 500)
  }
}
