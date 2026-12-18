'use client'

import { useSyncExternalStore } from 'react'

const query = '(width < 40rem)'

function subscribe(onChange: () => void) {
  const media = window.matchMedia(query)
  const handleChange = () => {
    // 목록이 교체되기 전에 현재 입력의 기존 blur 저장을 마친다.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    onChange()
  }
  media.addEventListener('change', handleChange)
  return () => media.removeEventListener('change', handleChange)
}

export function useBelowSm() {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false
  )
}
