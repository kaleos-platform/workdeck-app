'use client'

import { useEffect, useRef, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'

const FAIL_NOTICE =
  '링크의 작업 공간으로 바꾸지 못해 지금 작업 공간에서 열었어요. 구독할 작업 공간이 맞는지 왼쪽 위에서 확인하세요.'

// 안내 메일 링크의 ?space= 를 처리한다. 대상 공간 멤버십 검사는 POST /api/spaces/current 가 한다.
// 처리 중(space 파라미터가 남아 있는 동안)에는 page 가 구독 화면 대신 확인 중 문구를 보여준다.
export function SpaceParamSwitch({
  currentSpaceId,
  // 테스트에서 jsdom 의 location 대신 주입한다.
  navigate = (url: string) => window.location.replace(url),
}: {
  currentSpaceId: string
  navigate?: (url: string) => void
}) {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const space = searchParams.get('space')
  // 마지막으로 처리한 space 값 — 같은 값은 한 번만, 클라이언트 이동으로 다른 값이 붙으면 다시 처리한다.
  const handled = useRef<string | null>(null)
  const [notice, setNotice] = useState(false)

  useEffect(() => {
    if (!space || handled.current === space) return
    handled.current = space
    const without = (...keys: string[]) => {
      const params = new URLSearchParams(searchParams.toString())
      for (const k of ['space', ...keys]) params.delete(k)
      const qs = params.toString()
      return qs ? `${pathname}?${qs}` : pathname
    }
    if (space === currentSpaceId) {
      router.replace(without())
      return
    }
    fetch('/api/spaces/current', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ spaceId: space }),
    })
      .then((res) => {
        if (!res.ok) throw new Error('switch failed')
        // 쿠키 반영을 위해 전체 새로고침 — 쿼리에 space 가 없어 다시 전환하지 않는다.
        navigate(without())
      })
      .catch(() => {
        // 다른 공간에서 구독·내보내기 창이 열리지 않게 subscribe·export 도 지운다. 존재 여부를 드러내지 않는 같은 문구.
        setNotice(true)
        router.replace(without('subscribe', 'export'))
      })
  }, [space, currentSpaceId, pathname, router, searchParams, navigate])

  if (space) {
    return <p className="text-sm text-muted-foreground">작업 공간 확인 중…</p>
  }
  if (notice) {
    return (
      <p role="status" className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
        {FAIL_NOTICE}
      </p>
    )
  }
  return null
}
