import { POST as changePassword } from '../../../account/password/route'
import { requireOperator, writeAuditLog } from '@/lib/admin/auth'

// 어드민 호스트는 /api/admin/* 만 허용한다 — 계정 비밀번호 변경 라우트를 운영자 전용으로 감싸고,
// 변경이 모든 세션을 끊으므로 감사 로그는 클라이언트가 아니라 여기서 남긴다.
export async function POST(request: Request) {
  const auth = await requireOperator()
  if (!auth.ok) return auth.response
  const res = await changePassword(request)
  if (res.ok) {
    // 변경은 이미 끝났고 세션도 끊겼다 — 기록 실패로 실패 응답을 주면 화면이 로그인으로 가지 않는다.
    await writeAuditLog(auth.user.id, 'account.password.change', 'user', auth.user.id).catch((e) =>
      console.error('[admin/account/password] 감사 로그 실패', e)
    )
  }
  return res
}
