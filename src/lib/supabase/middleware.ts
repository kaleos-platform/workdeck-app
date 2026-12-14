import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { findBrokenSessionCookies } from './session-cookie'

export async function updateSession(request: NextRequest) {
  // 손상된 세션 쿠키는 auth-js 와 downstream 렌더에 넘기지 않고 지운다 → 비로그인 처리 → 다시 로그인.
  const broken = await findBrokenSessionCookies(request.cookies.getAll())
  if (broken.length) {
    broken.forEach((name) => request.cookies.delete(name))
    console.warn('[auth] 손상된 세션 쿠키 삭제', broken)
  }

  let supabaseResponse = NextResponse.next({
    request,
  })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => {
            request.cookies.set(name, value)
          })
          // 갱신된 쿠키를 다음 Server Component 요청에도 전달한다.
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) => {
            supabaseResponse.cookies.set(name, value, options)
          })
        },
      },
    }
  )

  // setAll 이 응답을 새로 만들 수 있어 삭제 쿠키는 인증 조회 뒤에 싣는다.
  const result = (authenticated: boolean) => {
    for (const name of broken) {
      if (!supabaseResponse.cookies.get(name)) {
        supabaseResponse.cookies.set(name, '', { path: '/', maxAge: 0 })
      }
    }
    return { supabaseResponse, authenticated }
  }

  const pathname = request.nextUrl.pathname
  if (pathname === '/d/coupang-ads' || /^\/d\/coupang-ads\/campaigns\/[^/]+$/.test(pathname)) {
    // 이 두 화면은 서버의 getUser·권한 검사를 유지한다. Proxy에서는 서명·만료 검증과 갱신만 한다.
    const { data, error } = await supabase.auth.getClaims()
    return result(!error && Boolean(data?.claims?.sub) && !data?.claims?.app_metadata?.withdrawn)
  }

  // 나머지 경로는 기존 서버 사용자 조회를 유지한다.
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser()

  // 탈퇴 신청 계정(app_metadata.withdrawn — src/lib/account/withdrawal.ts syncAuthBan)은 미인증 —
  // 세션이 남아 있어도 /login ↔ 앱 화면 왕복 리다이렉트가 생기지 않게 한다.
  return result(!error && Boolean(user) && !user?.app_metadata?.withdrawn)
}
