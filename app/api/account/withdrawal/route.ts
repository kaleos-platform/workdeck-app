import { NextResponse } from 'next/server'
import { z } from 'zod'
import { getUser } from '@/hooks/use-user'
import { errorResponse } from '@/lib/api-helpers'
import { requireAal2 } from '@/lib/auth/mfa'
import {
  checkWithdrawable,
  isWithdrawalEnabled,
  requestWithdrawal,
  WithdrawalError,
  WITHDRAWAL_GRACE_DAYS,
  WITHDRAWAL_REASONS,
  type WithdrawalReason,
} from '@/lib/account/withdrawal'
import { emailBlocks, renderEmail } from '@/lib/email/layout'
import { sendEmail } from '@/lib/email/send'
import { CONTACT_EMAIL } from '@/lib/marketing/company'
import { createClient } from '@/lib/supabase/server'

const bodySchema = z.object({
  confirm: z.literal('탈퇴'),
  reason: z
    .enum(Object.keys(WITHDRAWAL_REASONS) as [WithdrawalReason, ...WithdrawalReason[]])
    .nullish(),
})

const fmt = (d: Date) =>
  new Intl.DateTimeFormat('ko-KR', { dateStyle: 'long', timeZone: 'Asia/Seoul' }).format(d)

async function sendReceipt(to: string, purgeAt: Date) {
  const lines = [
    '워크덱 회원 탈퇴 신청이 접수되어 로그인이 차단되었습니다.',
    `${fmt(purgeAt)} 이후 계정과 혼자 쓰던 작업 공간의 데이터가 삭제됩니다.`,
    `그 전에 마음이 바뀌면 ${CONTACT_EMAIL} 로 이 메일 주소에서 복구를 요청해 주세요.`,
  ]
  try {
    await sendEmail({
      from: 'Workdeck <noreply@workdeck.work>',
      to,
      replyTo: CONTACT_EMAIL,
      subject: '[워크덱] 회원 탈퇴 신청이 접수되었습니다',
      html: renderEmail({
        preheader: '회원 탈퇴 신청 접수 안내',
        header: { kind: 'workdeck' },
        body: [
          emailBlocks.heading('회원 탈퇴 신청이 접수되었습니다'),
          ...lines.map((line) => emailBlocks.paragraph(line)),
        ],
        footer: ['워크덱 계정 안내 메일입니다.'],
      }),
      text: ['회원 탈퇴 신청이 접수되었습니다', '', ...lines].join('\n'),
    })
  } catch {
    // 접수 메일 실패는 탈퇴를 되돌리지 않는다.
  }
}

// GET /api/account/withdrawal — 탈퇴 가능 여부(삭제될 공간·남는 공간·유료 이용 중인 공간)
export async function GET() {
  const user = await getUser()
  if (!user) return errorResponse('로그인이 필요합니다', 401)
  if (!isWithdrawalEnabled()) return NextResponse.json({ enabled: false })
  const check = await checkWithdrawable(user.id)
  return NextResponse.json({ enabled: true, graceDays: WITHDRAWAL_GRACE_DAYS, check })
}

// POST /api/account/withdrawal — { confirm: '탈퇴', reason? } 탈퇴 신청 후 모든 기기 로그아웃
export async function POST(request: Request) {
  const user = await getUser()
  if (!user) return errorResponse('로그인이 필요합니다', 401)
  if (!isWithdrawalEnabled()) return errorResponse('지금은 탈퇴 신청을 받을 수 없습니다', 403)

  const mfa = await requireAal2()
  if (mfa) return mfa

  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return errorResponse('확인 문구로 「탈퇴」를 입력해 주세요', 400)

  let result: Awaited<ReturnType<typeof requestWithdrawal>>
  try {
    result = await requestWithdrawal(user.id, parsed.data.reason ?? null)
  } catch (err) {
    if (err instanceof WithdrawalError) {
      if (err.code === 'ALREADY') return errorResponse('이미 탈퇴를 신청한 계정입니다', 409)
      if (err.code === 'BLOCKED' && err.block) {
        const { reason, ...detail } = err.block
        return errorResponse('지금은 탈퇴할 수 없습니다. 화면을 새로고침해 안내를 확인해 주세요.', 409, {
          reason,
          ...detail,
        })
      }
    }
    console.error('[account/withdrawal] 신청 실패', err)
    return errorResponse('탈퇴 신청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.', 503)
  }

  // ban 은 refresh 를 막고, 이미 발급된 세션은 본인 클라이언트로 전 기기 로그아웃한다.
  const supabase = await createClient()
  await supabase.auth.signOut({ scope: 'global' }).catch(() => undefined)
  await sendReceipt(result.email, result.purgeEligibleAt)

  return NextResponse.json({
    ok: true,
    purgeEligibleAt: result.purgeEligibleAt,
    deletedSpaceCount: result.deleteSpaces.length,
  })
}
