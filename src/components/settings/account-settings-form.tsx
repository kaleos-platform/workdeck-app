'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Loader2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { PasswordInput } from '@/components/ui/password-input'
import { Label } from '@/components/ui/label'
import { fetchWithMfa, redirectIfMfaRequired } from '@/lib/auth/mfa-client'
import { useAuth } from '@/hooks/use-auth'
import { createClient } from '@/lib/supabase/client'

const MIN_PASSWORD_LENGTH = 8

export function AccountSettingsForm() {
  const { user } = useAuth()
  // 비밀번호가 있는 계정만 현재 비밀번호를 묻는다(Google 전용·초대 후 미설정은 바로 설정). 확인 전엔 묻는 쪽으로 둔다.
  const [hasPassword, setHasPassword] = useState(true)
  const [current, setCurrent] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    fetch('/api/account/password')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { hasPassword?: boolean } | null) => {
        if (typeof d?.hasPassword === 'boolean') setHasPassword(d.hasPassword)
      })
      .catch(() => undefined)
  }, [])

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (hasPassword && !current) {
      toast.error('현재 비밀번호를 입력하세요')
      return
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      toast.error(`비밀번호는 ${MIN_PASSWORD_LENGTH}자 이상이어야 합니다`)
      return
    }
    if (password !== confirm) {
      toast.error('새 비밀번호가 서로 다릅니다')
      return
    }

    setSaving(true)
    try {
      // 2단계 인증 필수 계정은 서버가 MFA_REQUIRED 를 주고 fetchWithMfa 가 제자리 인증 후 재전송한다.
      const res = await fetchWithMfa('/api/account/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: hasPassword ? current : undefined, newPassword: password }),
      })
      if (!res.ok) {
        // 인증 앱이 없는 필수 계정은 등록 화면으로 보낸다
        if (await redirectIfMfaRequired(res)) return
        const body = (await res.json().catch(() => null)) as { message?: string; code?: string } | null
        // 단계 인증 취소·실패는 fetchWithMfa 가 이미 안내했다
        if (!body?.code?.startsWith('MFA_'))
          toast.error(body?.message ?? '비밀번호 변경에 실패했습니다')
        return
      }
    } catch {
      toast.error('비밀번호 변경에 실패했습니다. 잠시 후 다시 시도해 주세요')
      return
    } finally {
      setSaving(false)
    }
    // 서버 변경은 이 계정의 모든 세션을 끊는다 — 새 비밀번호로 다시 로그인(SIGNED_OUT 이벤트가 로그인 화면으로 보낸다).
    toast.success('비밀번호를 변경했습니다. 새 비밀번호로 다시 로그인해 주세요')
    await createClient().auth.signOut({ scope: 'local' })
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>계정 정보</CardTitle>
          <CardDescription>로그인에 사용하는 계정입니다.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-1.5">
            <Label>이메일</Label>
            <Input value={user?.email ?? ''} disabled />
            <p className="text-xs text-muted-foreground">
              이메일 변경이 필요하면 고객센터로 문의해 주세요.
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>비밀번호 변경</CardTitle>
          <CardDescription>{MIN_PASSWORD_LENGTH}자 이상으로 설정하세요.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="max-w-sm space-y-4">
            {hasPassword && (
              <div className="space-y-1.5">
                <Label htmlFor="current-password">현재 비밀번호</Label>
                <PasswordInput
                  id="current-password"
                  autoComplete="current-password"
                  value={current}
                  onChange={(e) => setCurrent(e.target.value)}
                />
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="new-password">새 비밀번호</Label>
              <PasswordInput
                id="new-password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="confirm-password">새 비밀번호 확인</Label>
              <PasswordInput
                id="confirm-password"
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
            </div>
            <Button type="submit" disabled={saving || !password || !confirm || (hasPassword && !current)}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              비밀번호 변경
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  )
}
