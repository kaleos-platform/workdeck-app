import { SETTINGS_BILLING_PATH } from '@/lib/deck-routes'

// 안내 메일의 구독 링크 — 결제 화면이 대상 작업 공간으로 전환하도록 space 를 함께 싣는다.
export function subscribeLinkPath(deckAppId: string, spaceId: string): string {
  return `${SETTINGS_BILLING_PATH}?subscribe=${encodeURIComponent(deckAppId)}&space=${encodeURIComponent(spaceId)}`
}
