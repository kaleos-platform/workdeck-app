import Link from 'next/link'
import { sanitizeRedirectPath } from '@/lib/auth-redirect'
import { buildMarketingUrl } from '@/lib/domain'
import { getReleasedDeckIds } from '@/lib/billing/deck-release'
import {
  isInstantSignupEnabled,
  isLeadGateEnabled,
  verifyLeadToken,
} from '@/lib/marketing/lead-signup'
import { isEmailJoined } from '@/lib/marketing/lead-auth-user'
import { Button } from '@/components/ui/button'
import { LeadLinkExpired, SignupAccountSwitch, SignupForm } from '@/components/auth/signup-form'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

export const metadata = {
  title: 'Workdeck 회원가입',
  description: 'Workdeck 계정을 생성하세요',
}

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{
    redirectTo?: string
    email?: string | string[]
    lead?: string
    blocked?: string
  }>
}) {
  const { redirectTo, email, lead: token, blocked } = await searchParams
  const gateEnabled = isLeadGateEnabled()
  // GET 은 읽기만 한다 — 메일 스캐너가 링크를 미리 열어도 소비되지 않는다(토큰 소비는 POST 만).
  const verified =
    gateEnabled && typeof token === 'string' ? await verifyLeadToken(token).catch(() => null) : null
  const lead = verified?.lead ?? null
  // 가입 여부는 유효한 v2 링크(서명에 리드 이메일 포함)에서만 알려 준다 — v1 은 오라클이 되고,
  // 만료·폐기된 링크는 가입자여도 C(새 링크 받기)로 보낸다(재발송 쪽이 가입자에게 로그인 안내 메일).
  // 조회 실패(null)면 바로 가입을 열지 않고 기존 인증 메일 폼으로 보낸다.
  const joinedState =
    // 긴급 차단(off)이면 C 화면이 없으니 만료 링크도 예전처럼 조회해 가입자는 B 로 보낸다.
    lead && verified?.version === 2 && (!verified.expired || !isInstantSignupEnabled())
      ? await isEmailJoined(lead.email).then(
          (j) => j,
          () => null
        )
      : false
  const joined = joinedState === true
  const instant = Boolean(
    verified && verified.version === 2 && isInstantSignupEnabled() && joinedState !== null
  )
  const expired = Boolean(instant && verified?.expired)
  const restricted = gateEnabled && !lead
  const isBlocked = blocked === 'lead'
  // 준비중 업무는 구독 확인을 열지 않는다 — 조회 실패도 닫는다
  const leadDeckReleased = lead
    ? await getReleasedDeckIds().then(
        (ids) => ids.includes(lead.deck),
        () => false
      )
    : false
  const safeRedirectTo =
    sanitizeRedirectPath(redirectTo) ??
    (lead
      ? leadDeckReleased
        ? `/my-deck?subscribe=${encodeURIComponent(lead.deck)}`
        : '/my-deck'
      : null)
  const loginHref = safeRedirectTo
    ? `/login?redirectTo=${encodeURIComponent(safeRedirectTo)}`
    : '/login'

  return (
    <Card>
      <CardHeader className="space-y-1">
        <CardTitle className="text-2xl font-bold">Workdeck 회원가입</CardTitle>
        <CardDescription>
          {restricted
            ? '워크덱은 도입 문의 후 가입할 수 있습니다'
            : instant && !expired && !joined
              ? '도입 문의한 메일로 받은 링크라 이메일 인증 없이 바로 시작합니다.'
              : '가입 후 필요한 업무를 골라 시작하세요'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {isBlocked ? (
          <p role="alert" className="text-sm text-destructive">
            도입 문의에 남긴 이메일과 다른 계정입니다. 문의한 이메일로 계속하거나 새 이메일로 도입
            문의를 남겨 주세요.
          </p>
        ) : null}
        {restricted ? (
          <Button className="w-full" size="lg" asChild>
            <Link href={buildMarketingUrl('/recruiting#lead-form')}>도입 문의하기</Link>
          </Button>
        ) : null}
        {joined && lead ? (
          <div className="space-y-3 rounded-md border bg-muted/40 p-4 text-sm">
            <p className="font-medium">이미 가입한 이메일입니다</p>
            <p className="break-all text-muted-foreground">
              {lead.email} 계정으로 로그인해 주세요.
            </p>
            <Button className="w-full" size="lg" asChild>
              <Link href={loginHref}>로그인</Link>
            </Button>
          </div>
        ) : expired && typeof token === 'string' ? (
          <LeadLinkExpired token={token} />
        ) : (
          <SignupForm
            mode={instant ? 'verified' : 'email'}
            redirectTo={safeRedirectTo}
            email={lead?.email ?? (typeof email === 'string' ? email : '')}
            leadToken={lead ? token : undefined}
            emailLocked={Boolean(lead)}
            showEmailForm={!restricted}
            googleLabel={
              isBlocked
                ? '다른 Google 계정으로 계속'
                : restricted
                  ? '이미 문의했다면 Google 계정으로 계속'
                  : 'Google로 계속하기'
            }
          />
        )}

        <div className="text-center text-sm">
          <span className="text-muted-foreground">이미 계정이 있으신가요? </span>
          {isBlocked ? (
            <SignupAccountSwitch loginHref={loginHref} />
          ) : (
            <Link href={loginHref} className="font-medium text-primary hover:underline">
              로그인
            </Link>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
