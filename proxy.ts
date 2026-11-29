import { NextResponse, type NextRequest } from 'next/server'
import { updateSession } from '@/lib/supabase/middleware'
import { resolveRedirectPath } from '@/lib/auth-redirect'
import {
  buildAdminUrl,
  buildAppUrl,
  buildMarketingUrl,
  isAdminHost,
  isAppHost,
  isMarketingHost,
  normalizeHost,
} from '@/lib/domain'
import { COUPANG_ADS_BASE_PATH } from '@/lib/deck-routes'
import {
  CURRENT_SPACE_COOKIE,
  CURRENT_SPACE_COOKIE_OPTIONS,
} from '@/lib/spaces/current-space-cookie'
import { MARKETING_ONLY_PATHS } from '@/lib/marketing/routes'
import {
  SIGNUP_SOURCE_COOKIE,
  SIGNUP_SOURCE_COOKIE_MAX_AGE,
  signupSourceCookieDomain,
  signupSourceFromSearch,
} from '@/lib/marketing/signup-source'

function isPathOrChild(pathname: string, base: string) {
  return pathname === base || pathname.startsWith(`${base}/`)
}

function getRequestPathWithQuery(request: NextRequest) {
  return `${request.nextUrl.pathname}${request.nextUrl.search}`
}

function getDeckEntryPath(pathname: string): string | null {
  const matched = pathname.match(/^\/d\/([^/]+)$/)
  if (!matched) return null
  const deckKey = matched[1]
  if (!deckKey) return null
  return `/d/${deckKey}`
}

function getDeckLoginPath(pathname: string): string | null {
  const matched = pathname.match(/^\/d\/([^/]+)\/login$/)
  if (!matched) return null
  const deckKey = matched[1]
  if (!deckKey) return null
  return `/d/${deckKey}/login`
}

export async function proxy(request: NextRequest) {
  const sessionStarted = performance.now()
  const { supabaseResponse, authenticated } = await updateSession(request)
  const sessionDuration = performance.now() - sessionStarted
  const { pathname } = request.nextUrl
  if (isPathOrChild(pathname, COUPANG_ADS_BASE_PATH)) {
    // 세션 내용 없이 Proxy의 세션 갱신 시간만 응답에 기록한다.
    supabaseResponse.headers.append(
      'Server-Timing',
      `proxy_session;dur=${sessionDuration.toFixed(1)}`
    )
  }
  const response = routeRequest(request, authenticated, supabaseResponse)
  if (response !== supabaseResponse) {
    // redirect/rewrite 응답에서도 세션 갱신·삭제 쿠키를 보존한다.
    for (const cookie of supabaseResponse.cookies.getAll()) response.cookies.set(cookie)
  }
  // 가입 유입 경로 first-touch — utm_source 가 있고 쿠키가 아직 없을 때만 기록한다(redirect 응답에도 실린다).
  if (
    request.method === 'GET' &&
    request.nextUrl.searchParams.has('utm_source') &&
    !request.cookies.has(SIGNUP_SOURCE_COOKIE)
  ) {
    const source = signupSourceFromSearch(request.nextUrl.searchParams, pathname)
    if (source) {
      const host = normalizeHost(
        request.headers.get('x-forwarded-host') ?? request.headers.get('host')
      )
      response.cookies.set(SIGNUP_SOURCE_COOKIE, JSON.stringify(source), {
        httpOnly: true,
        sameSite: 'lax',
        secure: true,
        path: '/',
        maxAge: SIGNUP_SOURCE_COOKIE_MAX_AGE,
        domain: signupSourceCookieDomain(host),
      })
    }
  }
  // 페이지 GET 의 ?spaceId= 는 현재 Space 전환 입력이다(초대 수락·승인 링크). 응답 쿠키는 같은 요청의
  // layout 에 안 보이므로 쿠키를 싣고 spaceId 를 뗀 URL 로 한 번 더 보낸다. 멤버십 검증은 서버 해석기가 한다.
  // Link prefetch 는 사용자가 이동하지 않아도 오므로 전환하지 않는다(일반 RSC 이동 — router.replace — 은 전환).
  const h = request.headers
  const isPrefetch =
    h.has('next-router-prefetch') ||
    h.get('purpose') === 'prefetch' ||
    !!h.get('sec-purpose')?.includes('prefetch')
  const requestedSpace = request.nextUrl.searchParams.get('spaceId')
  if (
    request.method === 'GET' &&
    !isPrefetch &&
    !isPathOrChild(pathname, '/api') &&
    requestedSpace &&
    /^[A-Za-z0-9_-]{1,64}$/.test(requestedSpace) &&
    !(response.status >= 300 && response.status < 400)
  ) {
    const url = request.nextUrl.clone()
    url.searchParams.delete('spaceId')
    const redirect = NextResponse.redirect(url)
    for (const cookie of supabaseResponse.cookies.getAll()) redirect.cookies.set(cookie)
    const sourceCookie = response.cookies.get(SIGNUP_SOURCE_COOKIE)
    if (sourceCookie) redirect.cookies.set(sourceCookie)
    redirect.cookies.set(CURRENT_SPACE_COOKIE, requestedSpace, CURRENT_SPACE_COOKIE_OPTIONS)
    return redirect
  }
  return response
}

function routeRequest(
  request: NextRequest,
  authenticated: boolean,
  supabaseResponse: NextResponse
) {
  const { pathname, searchParams } = request.nextUrl
  const host = normalizeHost(request.headers.get('x-forwarded-host') ?? request.headers.get('host'))

  // dev/preview는 marketing/app/admin 오리진이 동일(단일 호스트)해 도메인 분리 로직이 자기 자신을 가리킴 — 프로덕션 분리 도메인에서만 적용
  const isSplitDomain = buildMarketingUrl('/') !== buildAppUrl('/')

  const isMarketingDomain = isMarketingHost(host)
  const isAppDomain = isAppHost(host)
  const isAdminDomain = isAdminHost(host)
  const isDeckEntryRoute = Boolean(getDeckEntryPath(pathname))
  const isDeckLoginRoute = Boolean(getDeckLoginPath(pathname))
  const isAdminPath = isPathOrChild(pathname, '/admin') || isPathOrChild(pathname, '/api/admin')

  // admin.workdeck.work — 운영자 웹 어드민 전용 도메인 (다층 방어 1계층: 호스트 격리 + 로그인 세션)
  if (isAdminDomain) {
    const adminAllowedPaths = ['/admin', '/api/admin', '/login', '/auth', '/oauth']
    const isAllowed = adminAllowedPaths.some((base) => isPathOrChild(pathname, base))

    // 루트는 /admin 으로 rewrite. 단 비로그인이면 rewrite 대신 로그인으로 보낸다 —
    // rewrite 먼저 하면 layout 의 requireOperator 가 notFound() 를 내 도메인 첫 진입이 404 로 보인다.
    if (pathname === '/') {
      if (!authenticated) {
        return NextResponse.redirect(
          buildAdminUrl(`/login?redirectTo=${encodeURIComponent('/admin')}`)
        )
      }
      return NextResponse.rewrite(new URL('/admin', request.url), {
        request: { headers: request.headers },
      })
    }

    if (!isAllowed) {
      return NextResponse.redirect(buildAdminUrl('/admin'))
    }

    if (isPathOrChild(pathname, '/admin') && !authenticated) {
      const redirectTo = getRequestPathWithQuery(request)
      return NextResponse.redirect(
        buildAdminUrl(`/login?redirectTo=${encodeURIComponent(redirectTo)}`)
      )
    }

    return supabaseResponse
  }

  // 비-admin 도메인의 프로덕션 분리 환경에서는 admin 표면 자체를 은닉 (404)
  if (isSplitDomain && isAdminPath) {
    return new NextResponse(null, { status: 404 })
  }

  if (isPathOrChild(pathname, '/dashboard')) {
    const suffix = pathname.replace(/^\/dashboard/, '')
    const targetPath = `${COUPANG_ADS_BASE_PATH}${suffix}`
    if (isMarketingDomain || isAppDomain) {
      return NextResponse.redirect(buildAppUrl(`${targetPath}${request.nextUrl.search}`))
    }
    return NextResponse.redirect(new URL(`${targetPath}${request.nextUrl.search}`, request.url))
  }

  // 도메인 정책:
  // - marketing(workdeck.work): 마케팅 경로만 허용
  // - app(app.workdeck.work): 앱 경로 중심으로 운영
  if (isMarketingDomain) {
    const appOnlyPaths = [
      '/login',
      '/signup',
      '/dashboard',
      '/workspace-setup',
      '/my-deck',
      '/space',
      '/invite',
      '/d',
      '/p',
      '/f',
      '/api',
      '/auth',
      '/oauth',
    ]
    // 도입 신청 폼은 마케팅 오리진에서 같은 오리진으로 POST 하므로 app 으로 넘기지 않는다
    const shouldMoveToApp =
      pathname !== '/api/public/leads' && appOnlyPaths.some((base) => isPathOrChild(pathname, base))
    if (shouldMoveToApp) {
      // 공개 공고(/p)는 검색 색인 호스트를 app 하나로 모으는 영구 이동(308)
      return NextResponse.redirect(
        buildAppUrl(getRequestPathWithQuery(request)),
        isPathOrChild(pathname, '/p') ? 308 : 307
      )
    }
  }

  if (isAppDomain) {
    if (pathname === '/' && isSplitDomain) {
      return NextResponse.redirect(buildAppUrl('/my-deck'))
    }
    const shouldMoveToMarketing =
      isSplitDomain && MARKETING_ONLY_PATHS.some((path) => isPathOrChild(pathname, path))
    if (shouldMoveToMarketing) {
      return NextResponse.redirect(buildMarketingUrl(getRequestPathWithQuery(request)))
    }
  }

  // 보호된 라우트 정의 (로그인 필수)
  const protectedRoutes = ['/workspace-setup', '/my-deck', '/space', '/settings', '/approvals']
  const isDeckProtectedRoute = isPathOrChild(pathname, '/d') && !isDeckLoginRoute
  const isProtectedRoute =
    isDeckProtectedRoute || protectedRoutes.some((route) => isPathOrChild(pathname, route))

  // 비로그인 전용 라우트 정의
  const authOnlyRoutes = ['/login', '/signup']
  const isAuthOnlyRoute =
    isDeckLoginRoute || authOnlyRoutes.some((route) => isPathOrChild(pathname, route))

  // 보호된 라우트인데 로그인 안 되어 있으면 로그인 페이지로 이동
  if (isProtectedRoute && !authenticated) {
    if (isDeckEntryRoute) {
      const deckPath = getDeckEntryPath(pathname)
      if (deckPath) {
        return NextResponse.redirect(buildAppUrl(`${deckPath}/login`))
      }
    }

    const redirectTo = getRequestPathWithQuery(request)
    return NextResponse.redirect(buildAppUrl(`/login?redirectTo=${encodeURIComponent(redirectTo)}`))
  }

  // 이미 로그인했는데 비로그인 전용 페이지 접근하면 목적지로 이동
  // 인증만 있고 가입 기록이 없는 사용자가 안내 화면과 초기 설정 사이를 반복하지 않게 한다.
  const isLeadBlockedSignup = pathname === '/signup' && searchParams.get('blocked') === 'lead'
  if (isAuthOnlyRoute && authenticated && !isLeadBlockedSignup) {
    if (isDeckLoginRoute) {
      const deckPath = getDeckLoginPath(pathname)
      if (deckPath) {
        return NextResponse.redirect(buildAppUrl(deckPath.replace(/\/login$/, '')))
      }
    }
    const redirectTo = resolveRedirectPath(searchParams.get('redirectTo'))
    return NextResponse.redirect(buildAppUrl(redirectTo))
  }

  // TODO: 워크스페이스 미생성 사용자가 /dashboard 접근 시 /workspace-setup으로 리다이렉트
  // 워크스페이스 존재 여부 확인은 proxy 단계에서 Prisma 직접 호출이 어려우므로
  // dashboard layout.tsx의 서버 컴포넌트에서 처리 예정

  return supabaseResponse
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)'],
}
