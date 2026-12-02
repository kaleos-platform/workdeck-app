'use client'

import { useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'

// 전체 새로고침 이동이 필요해(세션 쿠키 반영) assign 을 쓴다. 테스트에서 navigate 를 주입한다(jsdom location 은 대체 불가).
const hardNavigate = (url: string) => window.location.assign(url)

export function AdminSwitchAccountButton({
  navigate = hardNavigate,
}: {
  navigate?: (url: string) => void
}) {
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)

  async function handleClick() {
    setPending(true)
    setFailed(false)
    try {
      const { error } = await createClient().auth.signOut({ scope: 'local' })
      if (error) throw error
      navigate('/login?redirectTo=%2Fadmin')
    } catch {
      setFailed(true)
      setPending(false)
    }
  }

  return (
    <div className="space-y-2">
      <Button type="button" className="w-full" disabled={pending} onClick={handleClick}>
        로그아웃하고 다른 계정으로 로그인
      </Button>
      {failed && (
        <p role="alert" className="text-sm text-destructive">
          로그아웃하지 못했습니다. 다시 시도해 주세요
        </p>
      )}
    </div>
  )
}
