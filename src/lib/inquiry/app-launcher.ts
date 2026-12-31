'use client'

import { toast } from 'sonner'
import { appInquiryFormId } from '@/lib/inquiry/app-form'

type IdentityExpiredCallback = () => void | Promise<void>
type InquiryCommand =
  | ['open']
  | ['close']
  | ['toggle']
  | ['identify', string]
  | ['onIdentityExpired', IdentityExpiredCallback]
type InquiryApi = {
  open(): void
  close(): void
  toggle(): void
  identify(token: string): void
  onIdentityExpired(callback: IdentityExpiredCallback): void
  q?: InquiryCommand[]
}

declare global {
  interface Window {
    WorkdeckInquiry?: Partial<InquiryApi>
  }
}

let expiryRegistered = false

function inquiryApi(): InquiryApi {
  if (typeof window.WorkdeckInquiry?.open !== 'function') {
    const q: InquiryCommand[] = window.WorkdeckInquiry?.q ?? []
    window.WorkdeckInquiry = {
      q,
      open: () => {
        q.push(['open'])
      },
      close: () => {
        q.push(['close'])
      },
      toggle: () => {
        q.push(['toggle'])
      },
      identify: (token) => {
        q.push(['identify', token])
      },
      onIdentityExpired: (callback) => {
        q.push(['onIdentityExpired', callback])
      },
    }
  }
  return window.WorkdeckInquiry as InquiryApi
}

async function fetchIdentity(): Promise<string | null> {
  const response = await fetch('/api/inquiry-identity', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ page: window.location.pathname, formUuid: appInquiryFormId() }),
    cache: 'no-store',
  })
  if (!response.ok) throw new Error('Inquiry identity request failed')
  const body: unknown = await response.json()
  if (
    !body ||
    typeof body !== 'object' ||
    !('token' in body) ||
    (body.token !== null && typeof body.token !== 'string')
  ) {
    throw new Error('Invalid inquiry identity response')
  }
  return body.token
}

async function refreshIdentity() {
  try {
    const token = await fetchIdentity()
    if (token) inquiryApi().identify(token)
  } catch {
    toast.error('문의 사용자 정보를 확인하지 못했습니다. 다시 시도해 주세요.')
  }
}

export async function openWorkdeckInquiry(): Promise<void> {
  try {
    const token = await fetchIdentity()
    const api = inquiryApi()
    if (!expiryRegistered) {
      api.onIdentityExpired(refreshIdentity)
      expiryRegistered = true
    }
    if (token) api.identify(token)
    api.open()
  } catch {
    toast.error('의견 남기기를 열지 못했습니다. 다시 시도해 주세요.')
  }
}
