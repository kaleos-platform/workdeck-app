'use client'

import { useState } from 'react'
import { useHydrated } from '@/hooks/use-hydrated'
import { useRouter } from 'next/navigation'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { toast } from 'sonner'
import { AlertCircle } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { AUTH_TIMEOUT_MESSAGE, isAuthServerError, withAuthTimeout } from '@/lib/auth/auth-timeout'
import { resetPasswordSchema, type ResetPasswordInput } from '@/lib/validations/auth'
import { Button } from '@/components/ui/button'
import { PasswordInput } from '@/components/ui/password-input'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'

export function ResetPasswordForm() {
  const hydrated = useHydrated()
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const router = useRouter()
  const supabase = createClient()

  const form = useForm<ResetPasswordInput>({
    resolver: zodResolver(resetPasswordSchema),
    defaultValues: { password: '', confirmPassword: '' },
  })

  async function onSubmit(data: ResetPasswordInput) {
    setIsLoading(true)
    setError(null)

    const result = await withAuthTimeout(
      supabase.auth.updateUser({
        password: data.password,
        data: { password_set: true },
      })
    )

    if (!result) {
      setError(AUTH_TIMEOUT_MESSAGE)
      setIsLoading(false)
      return
    }

    const { error: updateError } = result
    if (updateError) {
      setError(
        isAuthServerError(updateError)
          ? AUTH_TIMEOUT_MESSAGE
          : '비밀번호 변경에 실패했습니다. 링크가 만료되었을 수 있습니다. 다시 시도해주세요.'
      )
      setIsLoading(false)
      return
    }

    toast.success('비밀번호가 성공적으로 변경되었습니다.')
    await withAuthTimeout(supabase.auth.signOut())
    router.push('/login?reset=success')
  }

  return (
    <Form {...form}>
      <form method="post" onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
        <fieldset disabled={!hydrated} className="space-y-4">
          <FormField
            control={form.control}
            name="password"
            render={({ field }) => (
              <FormItem>
                <FormLabel>새 비밀번호</FormLabel>
                <FormControl>
                  <PasswordInput
                    placeholder="••••••••"
                    autoComplete="new-password"
                    disabled={isLoading}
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
              <FormItem>
                <FormLabel>비밀번호 확인</FormLabel>
                <FormControl>
                  <PasswordInput
                    placeholder="••••••••"
                    autoComplete="new-password"
                    disabled={isLoading}
                    {...field}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          {error && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <Button type="submit" className="w-full" disabled={isLoading} size="lg">
            {isLoading ? '변경 중...' : '비밀번호 변경'}
          </Button>
        </fieldset>
      </form>
    </Form>
  )
}
