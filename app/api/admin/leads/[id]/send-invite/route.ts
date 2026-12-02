import { NextResponse } from 'next/server'
import { requireAdminPermission } from '@/lib/admin/auth'
import { errorResponse } from '@/lib/api-helpers'
import { sendLeadInvite } from '@/lib/marketing/lead-invite-send'
import { leadInviteSchema } from '@/lib/validations/lead-invite'

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminPermission('LEADS')
  if (!auth.ok) return auth.response
  const parsed = leadInviteSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return errorResponse('메시지는 300자 이내로 입력해 주세요', 400)
  const { id } = await params
  const result = await sendLeadInvite({
    leadId: id,
    actorUserId: auth.user.id,
    message: parsed.data.message,
  })
  switch (result.kind) {
    case 'notFound':
      return errorResponse('도입 신청을 찾을 수 없습니다', 404)
    case 'dropped':
      return errorResponse('종료된 신청에는 가입 링크를 재발송할 수 없습니다', 409)
    case 'notReleased':
      return errorResponse(
        '공개 업무 신청이 없어 가입 링크를 보낼 수 없습니다(준비중 업무 신청)',
        409
      )
    case 'alreadyJoined':
      return errorResponse('이미 가입한 이메일이라 가입 링크를 보내지 않습니다', 409)
    case 'linkError':
      return errorResponse('가입 링크를 만들 수 없습니다. 잠시 후 다시 시도해 주세요', 503)
    case 'alreadySent':
      return NextResponse.json({ ok: true, alreadySent: true })
    case 'mailDisabled':
      return errorResponse('메일 발송 설정을 확인해 주세요. 발송되지 않았습니다', 503)
    case 'conflict':
      return errorResponse('이미 발송 중이거나 같은 날 다른 내용으로 보낸 메일이 있습니다', 409)
    case 'mailFailed':
      return errorResponse(
        '가입 링크 재발송 메일 발송에 실패했습니다. 잠시 후 다시 시도해 주세요',
        502
      )
    case 'recordFailed':
      return errorResponse(
        '메일은 나갔을 수 있습니다. 기록 저장에 실패했습니다. 처음과 같은 메시지로 다시 눌러도 같은 날은 중복 발송되지 않습니다',
        500
      )
    case 'sent':
      return NextResponse.json({ ok: true })
  }
}
