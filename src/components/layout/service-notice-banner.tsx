'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'
import { Info, OctagonAlert, TriangleAlert, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { ServiceNoticeView } from '@/lib/service-notice'

export type { ServiceNoticeView }

const POLL_MS = 60_000

const LEVELS = {
  INFO: {
    Icon: Info,
    prefix: '안내:',
    tone: 'bg-blue-50 border-blue-200 text-blue-700 dark:bg-blue-950 dark:border-blue-800 dark:text-blue-400',
  },
  WARNING: {
    Icon: TriangleAlert,
    prefix: '주의:',
    tone: 'bg-amber-50 border-amber-200 text-amber-700 dark:bg-amber-950 dark:border-amber-800 dark:text-amber-400',
  },
  OUTAGE: {
    Icon: OctagonAlert,
    prefix: '장애:',
    tone: 'bg-red-50 border-red-200 text-red-700 dark:bg-red-950 dark:border-red-800 dark:text-red-400',
  },
} as const

// localStorage 를 외부 저장소로 구독. 서버 렌더는 「닫음」으로 보고(닫기 가능한 공지는 하이드레이션 뒤 나타남)
// — 반대로 하면 이미 닫은 공지가 첫 화면에 잠깐 보였다 사라진다. 장애 공지는 닫기와 무관하게 서버에서 바로 보인다.
const listeners = new Set<() => void>()
const subscribe = (cb: () => void) => {
  listeners.add(cb)
  return () => void listeners.delete(cb)
}
const useDismissed = (key: string | null) =>
  useSyncExternalStore(
    subscribe,
    () => key !== null && localStorage.getItem(key) !== null,
    () => key !== null
  )

const dismissKey = (n: ServiceNoticeView) => `notice-dismissed:${n.id}:${n.updatedAt}`

/**
 * 서비스 상단 안내 배너. 초기값은 서버 prop, 이후 60초마다(+탭이 다시 보일 때) 재조회한다.
 * poll=false 는 어드민 미리보기용(조회·닫기 저장 없음).
 */
export function ServiceNoticeBanner({
  initial,
  poll = true,
}: {
  initial: ServiceNoticeView | null
  poll?: boolean
}) {
  const [state, setState] = useState({ initial, notice: initial })
  // 서버에서 새 prop 이 내려오면(페이지 이동·미리보기 편집) 맞춘다 — 렌더 중 보정(React 권장 패턴)
  if (state.initial !== initial) setState({ initial, notice: initial })
  const notice = state.notice

  useEffect(() => {
    if (!poll) return
    const refresh = async () => {
      try {
        const res = await fetch('/api/service-notice', { cache: 'no-store' })
        if (res.ok) {
          const next = (await res.json()).notice ?? null
          setState((s) => ({ ...s, notice: next }))
        }
      } catch {
        // 일시 오류는 기존 표시 유지
      }
    }
    const timer = setInterval(refresh, POLL_MS)
    const onVisible = () => document.visibilityState === 'visible' && refresh()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [poll])

  const key = notice && poll ? dismissKey(notice) : null
  const dismissed = useDismissed(key)

  if (!notice) return null
  const closable = notice.level !== 'OUTAGE'
  if (closable && dismissed) return null

  const { Icon, prefix, tone } = LEVELS[notice.level]
  // 미리보기(poll=false)에서는 저장하지 않는다
  const close = () => {
    if (!key) return
    localStorage.setItem(key, '1')
    listeners.forEach((l) => l())
  }

  return (
    <div
      role="status"
      className={cn('flex items-start gap-2 border-b px-4 py-2 text-sm md:px-8', tone)}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <p className={cn('min-w-0 flex-1 break-words', notice.level === 'OUTAGE' && 'font-medium')}>
        <span className="sr-only">{prefix}</span> {notice.message}
        {notice.linkUrl && (
          <>
            {' '}
            <a
              href={notice.linkUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-2"
            >
              자세히 보기
            </a>
          </>
        )}
      </p>
      {closable && (
        <button
          type="button"
          aria-label="공지 닫기"
          onClick={close}
          className="-my-2 -mr-2 flex size-11 shrink-0 items-center justify-center rounded-md focus-visible:ring-2 focus-visible:ring-current focus-visible:outline-none md:-mr-3 md:size-8"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      )}
    </div>
  )
}
