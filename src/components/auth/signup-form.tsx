'use client'

import { useState } from 'react'
import { useHydrated } from '@/hooks/use-hydrated'
import { useRouter } from 'next/navigation'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { AUTH_TIMEOUT_MESSAGE, withAuthTimeout } from '@/lib/auth/auth-timeout'
import {
  emailConfirmRedirect,
  resolveRedirectPath,
  sanitizeRedirectPath,
} from '@/lib/auth-redirect'
import { signupSourceFromSearch } from '@/lib/marketing/signup-source'
import { PENDING_EMAIL_KEY } from '@/components/auth/login-form'
import { signupSchema, type SignupInput } from '@/lib/validations/auth'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PasswordInput } from '@/components/ui/password-input'
import { Separator } from '@/components/ui/separator'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'

interface SignupFormProps {
  /** verified: 도입 신청 가입 링크(v2) — 인증 메일 없이 바로 가입. email: 기존 인증 메일 흐름 */
  mode?: 'verified' | 'email'
  redirectTo?: string | null
  email?: string
  leadToken?: string
  emailLocked?: boolean
  showEmailForm?: boolean
  googleLabel?: string
}

export function SignupForm({
  mode = 'email',
  redirectTo,
  email,
  leadToken,
  emailLocked = false,
  showEmailForm = true,
  googleLabel = 'Google로 계속하기',
}: SignupFormProps) {
  const hydrated = useHydrated()
  const [isLoading, setIsLoading] = useState(false)
  const [isGoogleLoading, setIsGoogleLoading] = useState(false)
  const router = useRouter()
  const supabase = createClient()
  const nextPath = resolveRedirectPath(redirectTo)

  const form = useForm<SignupInput>({
    resolver: zodResolver(signupSchema),
    defaultValues: {
      email: email ?? '',
      password: '',
      confirmPassword: '',
      name: '',
    },
  })

  async function signUpWithEmail(data: SignupInput) {
    setIsLoading(true)

    const result = await withAuthTimeout(
      supabase.auth.signUp({
        email: data.email,
        password: data.password,
        options: {
          emailRedirectTo: emailConfirmRedirect(window.location.origin, nextPath),
          data: {
            name: data.name || '',
            // 인증 메일 템플릿이 next={{ .Data.signup_next }} 로 쓴다. GoTrue 는 값을 인코딩하지 않아(2026-11-24 실메일 확인)
            // 경로의 ?·& 가 링크 파라미터를 깨뜨리므로 여기서 인코딩해 싣는다.
            signup_next: encodeURIComponent(sanitizeRedirectPath(redirectTo) ?? ''),
            // 다른 기기에서 메일 인증해도 유입 경로가 남도록 user_metadata 에 싣는다
            signup_source: signupSourceFromSearch(new URLSearchParams(window.location.search)),
          },
        },
      })
    )

    if (!result) {
      toast.error(AUTH_TIMEOUT_MESSAGE)
      setIsLoading(false)
      return
    }

    const { error } = result
    if (error) {
      toast.error(error.message)
      setIsLoading(false)
      return
    }

    sessionStorage.setItem(PENDING_EMAIL_KEY, data.email)
    const params = new URLSearchParams({ verified: 'pending' })
    const safeRedirect = sanitizeRedirectPath(redirectTo)
    if (safeRedirect) {
      params.set('redirectTo', safeRedirect)
    }
    router.push(`/login?${params.toString()}`)
  }

  async function onSubmit(data: SignupInput) {
    if (mode !== 'verified' || !leadToken) return signUpWithEmail(data)
    setIsLoading(true)
    let res: Response | null = null
    try {
      res = await fetch('/api/auth/lead-signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: leadToken,
          password: data.password,
          confirmPassword: data.confirmPassword,
          ...(data.name && { name: data.name }),
        }),
      })
    } catch {
      // 네트워크 오류 — 아래에서 안내
    }
    const result = res ? ((await res.json().catch(() => null)) as { code?: string } | null) : null
    if (res?.ok) {
      const login = await withAuthTimeout(
        supabase.auth.signInWithPassword({ email: data.email, password: data.password })
      )
      if (!login || login.error) {
        toast.error('가입은 완료됐습니다. 로그인해 주세요.')
        const loginRedirect = sanitizeRedirectPath(redirectTo)
        router.push(
          `/login${loginRedirect ? `?redirectTo=${encodeURIComponent(loginRedirect)}` : ''}`
        )
        return
      }
      const safeRedirect = sanitizeRedirectPath(redirectTo)
      router.push(
        `/workspace-setup${safeRedirect ? `?redirectTo=${encodeURIComponent(safeRedirect)}` : ''}`
      )
      router.refresh()
      return
    }
    const code = result?.code
    if (code === 'NEEDS_EMAIL_CONFIRM' || code === 'DISABLED') return signUpWithEmail(data)
    if (code === 'ALREADY_JOINED' || code === 'EXPIRED' || code === 'INVALID') {
      router.refresh()
    } else if (code === 'INVALID_INPUT') {
      toast.error('입력한 내용을 확인해 주세요.')
    } else if (code === 'WEAK_PASSWORD') {
      toast.error('비밀번호가 너무 쉽습니다. 다른 비밀번호를 입력해 주세요.')
    } else if (res?.status === 429) {
      toast.error('요청이 너무 잦습니다. 잠시 후 다시 시도해 주세요.')
    } else {
      toast.error('가입에 실패했습니다. 잠시 후 다시 시도해 주세요.')
    }
    setIsLoading(false)
  }

  async function handleGoogleSignup() {
    setIsGoogleLoading(true)

    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(nextPath)}`,
        queryParams: { prompt: 'select_account' },
      },
    })

    if (error) {
      toast.error('구글 로그인에 실패했습니다')
      setIsGoogleLoading(false)
    }
    // 성공 시 구글 페이지로 이동하므로 로딩 상태 유지
  }

  const isAnyLoading = isLoading || isGoogleLoading

  return (
    <div className="space-y-4">
      {/* 구글 회원가입 버튼 */}
      <Button
        variant="outline"
        className="w-full"
        size="lg"
        onClick={handleGoogleSignup}
        disabled={isAnyLoading}
        type="button"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 48 48"
          className="mr-2 h-5 w-5"
          aria-hidden="true"
        >
          <path
            fill="#EA4335"
            d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
          />
          <path
            fill="#4285F4"
            d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
          />
          <path
            fill="#FBBC05"
            d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
          />
          <path
            fill="#34A853"
            d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
          />
          <path fill="none" d="M0 0h48v48H0z" />
        </svg>
        {isGoogleLoading ? '연결 중...' : googleLabel}
      </Button>

      {emailLocked ? (
        <p className="text-xs text-muted-foreground">이 이메일의 Google 계정으로 계속해 주세요.</p>
      ) : null}
      {showEmailForm ? (
        <>
          {/* 구분선 */}
          <div className="relative flex items-center">
            <Separator className="flex-1" />
            <span className="mx-3 text-xs text-muted-foreground">또는</span>
            <Separator className="flex-1" />
          </div>

          {/* 이메일/비밀번호 폼 */}
          <Form {...form}>
            <form method="post" onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
              <fieldset disabled={!hydrated} className="space-y-4">
                <FormField
                  control={form.control}
                  name="name"
                  render={({ field }) => (
                    <FormItem id="signup-name-field">
                      <FormLabel>이름 (선택)</FormLabel>
                      <FormControl>
                        <Input placeholder="홍길동" disabled={isAnyLoading} {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="email"
                  render={({ field }) => (
                    <FormItem id="signup-email-field">
                      <FormLabel>이메일</FormLabel>
                      <FormControl>
                        <Input
                          placeholder="name@example.com"
                          type="email"
                          readOnly={emailLocked}
                          disabled={isAnyLoading}
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="password"
                  render={({ field }) => (
                    <FormItem id="signup-password-field">
                      <FormLabel>비밀번호</FormLabel>
                      <FormControl>
                        <PasswordInput
                          placeholder="••••••••"
                          autoComplete="new-password"
                          disabled={isAnyLoading}
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="confirmPassword"
                  render={({ field }) => (
                    <FormItem id="signup-confirm-password-field">
                      <FormLabel>비밀번호 확인</FormLabel>
                      <FormControl>
                        <PasswordInput
                          placeholder="••••••••"
                          autoComplete="new-password"
                          disabled={isAnyLoading}
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <Button type="submit" className="w-full" disabled={isAnyLoading} size="lg">
                  {isLoading
                    ? '회원가입 중...'
                    : mode === 'verified'
                      ? '가입하고 바로 시작'
                      : '회원가입'}
                </Button>
              </fieldset>
              {mode === 'verified' ? (
                <p className="text-center text-xs text-muted-foreground">
                  가입하면 바로 로그인되고, 작업 공간 이름을 정한 뒤 시작합니다.
                </p>
              ) : null}
            </form>
          </Form>
        </>
      ) : null}
    </div>
  )
}

/** 차단 안내에서 기존 세션을 지운 뒤 이메일 로그인도 다시 고를 수 있게 한다. */
export function SignupAccountSwitch({ loginHref }: { loginHref: string }) {
  const [loading, setLoading] = useState(false)
  const router = useRouter()
  async function switchAccount() {
    setLoading(true)
    const result = await withAuthTimeout(createClient().auth.signOut())
    if (!result || result.error) {
      toast.error('로그아웃에 실패했습니다. 다시 시도해 주세요.')
      setLoading(false)
      return
    }
    router.push(loginHref)
    router.refresh()
  }
  return (
    <Button type="button" variant="link" disabled={loading} onClick={switchAccount}>
      {loading ? '로그아웃 중...' : '다른 계정으로 로그인'}
    </Button>
  )
}

/** 만료된 가입 링크(v2) — 새 링크를 신청 메일로 받는다. 결과와 무관하게 같은 문구를 보여 준다. */
export function LeadLinkExpired({ token }: { token: string }) {
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle')
  async function resend() {
    setState('sending')
    try {
      await fetch('/api/auth/lead-signup/resend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      })
    } catch {
      // 같은 문구로 안내한다
    }
    setState('sent')
  }
  return (
    <div className="space-y-3 rounded-md border bg-muted/40 p-4 text-sm">
      <p className="font-medium">가입 링크가 만료되었습니다</p>
      {state === 'sent' ? (
        <p role="status" className="text-muted-foreground">
          메일을 보냈습니다. 받은편지함을 확인해 주세요.
        </p>
      ) : (
        <>
          <p className="text-muted-foreground">
            도입 문의한 메일로 새 가입 링크를 받을 수 있습니다.
          </p>
          <Button
            type="button"
            className="w-full"
            size="lg"
            disabled={state === 'sending'}
            onClick={resend}
          >
            {state === 'sending' ? '보내는 중...' : '새 가입 링크 메일로 받기'}
          </Button>
        </>
      )}
    </div>
  )
}
