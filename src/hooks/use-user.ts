import { cache } from 'react'
import { createClient } from '@/lib/supabase/server'
import { isUserWithdrawn } from '@/lib/account/withdrawn'

// 서버 렌더링 한 요청 안에서만 인증 조회를 공유한다. 요청 간에는 재사용하지 않는다.
export const getUser = cache(async function getUser() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  // 탈퇴 신청 계정은 Supabase 세션이 남아 있어도(ban·세션 폐기 지연) 미인증으로 본다.
  // 서버 공통 인증 헬퍼(resolveDeckContext·requireAdminPermission 등)가 모두 여기를 거친다.
  if (user && (await isUserWithdrawn(user.id))) return null
  return user
})
