'use client'

import { useSyncExternalStore, type ReactNode } from 'react'

const noopSubscribe = () => () => {}

/** utm_source가 같고, until이 있으면 그 시각 전일 때만 true */
export function isUtmVisible(search: string, source: string, until?: string, now = Date.now()) {
  if (new URLSearchParams(search).get('utm_source') !== source) return false
  return until === undefined || now < Date.parse(until)
}

/** 정적 페이지에서 utm_source가 맞는 방문자에게만 children을 보인다. 서버 렌더는 항상 숨김. */
export function UtmOnly({
  source,
  until,
  children,
}: {
  source: string
  until?: string
  children: ReactNode
}) {
  const show = useSyncExternalStore(
    noopSubscribe,
    () => isUtmVisible(window.location.search, source, until),
    () => false
  )
  return show ? children : null
}
