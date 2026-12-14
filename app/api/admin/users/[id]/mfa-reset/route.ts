import { NextResponse } from 'next/server'
import { requireAdminPermission, writeAuditLog } from '@/lib/admin/auth'
import { errorResponse } from '@/lib/api-helpers'
import { requireRecentAal2 } from '@/lib/auth/mfa'
import { emailBlocks, renderEmail } from '@/lib/email/layout'
import { sendEmail } from '@/lib/email/send'
import { CONTACT_EMAIL } from '@/lib/marketing/company'
import { prisma } from '@/lib/prisma'
import { getSupabaseAdminClient } from '@/lib/supabase/admin'
import { mfaResetSchema } from '@/lib/validations/admin-users'

const NOTICE = [
  '고객센터 요청에 따라 계정의 인증 앱 등록이 초기화되었습니다.',
  '다음 로그인 때 인증 앱을 다시 등록할 수 있습니다.',
  `본인이 요청하지 않았다면 즉시 ${CONTACT_EMAIL} 로 연락하고 비밀번호를 바꿔 주세요.`,
]

async function notifyReset(to: string): Promise<boolean> {
  try {
    return await sendEmail({
      from: 'Workdeck <noreply@workdeck.work>',
      to,
      replyTo: CONTACT_EMAIL,
      subject: '[워크덱] 2단계 인증 앱이 초기화되었습니다',
      html: renderEmail({
        preheader: '인증 앱 등록이 초기화되었습니다',
        header: { kind: 'workdeck' },
        body: [
          emailBlocks.heading('2단계 인증 앱이 초기화되었습니다'),
          ...NOTICE.map((line) => emailBlocks.paragraph(line)),
        ],
        footer: ['워크덱 보안 안내 메일입니다.'],
      }),
      text: ['2단계 인증 앱이 초기화되었습니다', '', ...NOTICE].join('\n'),
    })
  } catch {
    return false
  }
}

// POST /api/admin/users/[id]/mfa-reset — { reason, evidence }
// 인증 앱을 잃은 사용자의 TOTP factor 를 모두 지운다. 요청한 운영자는 15분 이내 TOTP 인증이 필요하다.
// start 감사 기록이 실패하면 삭제하지 않는다. start 만 있고 done 이 없으면 중단 건 — 재실행하면 남은 factor 만 지운다.
// 기존 세션은 userId 단위로 폐기할 수 없다(ban 라우트와 같은 한계) — 의심 건은 계정 정지로 대응.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminPermission('USERS')
  if (!auth.ok) return auth.response

  const stale = await requireRecentAal2(15 * 60)
  if (stale) return stale

  const { id } = await params

  const target = await prisma.user.findUnique({
    where: { id },
    select: { id: true, email: true, platformRole: true },
  })
  if (!target) return errorResponse('사용자를 찾을 수 없습니다', 404)

  if (id === auth.user.id) {
    return errorResponse('본인 계정은 어드민에서 초기화할 수 없습니다', 400)
  }
  if (target.platformRole === 'OPERATOR') {
    return errorResponse(
      '운영자 계정은 어드민에서 변경할 수 없습니다. scripts/grant-operator.mjs로 처리하세요.',
      400
    )
  }

  const body = await request.json().catch(() => null)
  const parsed = mfaResetSchema.safeParse(body)
  if (!parsed.success) {
    return errorResponse('요청 본문이 올바르지 않습니다', 422, { issues: parsed.error.issues })
  }
  const { reason, evidence } = parsed.data

  const mfa = getSupabaseAdminClient().auth.admin.mfa
  const { data: list, error: listError } = await mfa.listFactors({ userId: id })
  if (listError) {
    return errorResponse('인증 앱 목록 조회에 실패했습니다', 502, { authError: listError.message })
  }
  const factors = list?.factors ?? []

  await writeAuditLog(auth.user.id, 'user.mfa.reset.start', 'user', id, {
    email: target.email,
    reason,
    evidence,
    factorCount: factors.length,
  })

  let deleted = 0
  let failed = 0
  for (const factor of factors) {
    const { error } = await mfa.deleteFactor({ id: factor.id, userId: id })
    if (error) failed++
    else deleted++
  }

  const notified = deleted > 0 ? await notifyReset(target.email) : false

  // 삭제·메일은 이미 끝났다 — done 기록 실패로 500 을 주면 운영자가 실패로 알고 재시도한다. start 기록은 남아 있다.
  await writeAuditLog(auth.user.id, 'user.mfa.reset.done', 'user', id, {
    email: target.email,
    deleted,
    failed,
    notified,
  }).catch((e) =>
    console.error('[mfa-reset] done 감사 기록 실패', { userId: id, error: String(e) })
  )

  if (failed > 0) return NextResponse.json({ deleted, failed, notified }, { status: 502 })
  return NextResponse.json({ ok: true, deleted, failed: 0, notified })
}
