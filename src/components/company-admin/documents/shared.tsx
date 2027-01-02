'use client'

import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { getTodayStrKst } from '@/lib/date-range'

export const DOCUMENTS_API = '/api/company-admin/documents'
// 모바일 터치 영역 44px
export const TOUCH = 'min-h-11 md:min-h-9'
export const MEMO_PLACEHOLDER = '찾을 때 쓸 메모. 주민번호·비밀번호는 적지 마세요.'

/** JSON 요청. 실패하면 서버 문구(없으면 fallback)를 담아 throw. */
export async function requestJson<T>(
  url: string,
  init?: { method?: string; body?: unknown; signal?: AbortSignal },
  fallback = '요청을 처리하지 못했습니다'
): Promise<T> {
  const res = await fetch(url, {
    method: init?.method,
    signal: init?.signal,
    cache: 'no-store',
    ...(init?.body !== undefined && {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(init.body),
    }),
  })
  const body = await res.json().catch(() => null)
  if (!res.ok) throw new Error((body as { message?: string } | null)?.message ?? fallback)
  return body as T
}

export const errorMessage = (e: unknown) =>
  e instanceof Error ? e.message : '요청을 처리하지 못했습니다'

/** 누를 때마다 새 60초 링크를 받는다. Safari 는 await 뒤의 window.open 을 막아 탭을 먼저 연다. */
export async function openDocumentFile(id: string, action: 'VIEW' | 'DOWNLOAD') {
  const tab = action === 'VIEW' ? window.open('', '_blank') : null
  if (tab) tab.opener = null
  try {
    const { url } = await requestJson<{ url: string }>(
      `${DOCUMENTS_API}/${id}/url?action=${action}`,
      undefined,
      '서류를 열지 못했습니다'
    )
    if (tab) tab.location.href = url
    else window.location.assign(url)
  } catch (e) {
    tab?.close()
    throw e
  }
}

export function ExpiryText({ expiresAt }: { expiresAt: string | null }) {
  if (!expiresAt) return <span className="text-muted-foreground">—</span>
  const days = Math.round((Date.parse(expiresAt) - Date.parse(getTodayStrKst())) / 86_400_000)
  return (
    <span className="inline-flex flex-wrap items-center gap-1 tabular-nums">
      {expiresAt}
      {days < 0 ? (
        <Badge
          variant="outline"
          className="border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-400"
        >
          만료됨
        </Badge>
      ) : days <= 30 ? (
        <Badge
          variant="outline"
          className="border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-400"
        >
          만료 D-{days}
        </Badge>
      ) : null}
    </span>
  )
}

export function DateFields({
  issuedAt,
  expiresAt,
  onChange,
  disabled,
}: {
  issuedAt: string
  expiresAt: string
  onChange: (key: 'issuedAt' | 'expiresAt', value: string) => void
  disabled?: boolean
}) {
  return (
    <div className="grid grid-cols-2 gap-3">
      {(
        [
          ['issuedAt', '발급일', issuedAt],
          ['expiresAt', '만료일', expiresAt],
        ] as const
      ).map(([key, label, value]) => (
        <div key={key} className="min-w-0 space-y-1.5">
          <Label htmlFor={`doc-${key}`}>{label}</Label>
          <div className="relative">
            <Input
              id={`doc-${key}`}
              type="date"
              value={value}
              disabled={disabled}
              onChange={(e) => onChange(key, e.target.value)}
              // WebKit 은 빈 date 입력에 오늘 날짜를 흐리게 그린다 — 비었으면 글자를 숨기고 「없음」을 겹친다.
              className={value ? TOUCH : `${TOUCH} peer text-transparent focus:text-foreground`}
            />
            {!value && (
              <span
                aria-hidden
                className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground peer-focus:hidden"
              >
                없음
              </span>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}

export function MemoField({
  value,
  onChange,
}: {
  value: string
  onChange: (value: string) => void
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor="doc-memo">메모</Label>
      <Textarea
        id="doc-memo"
        value={value}
        maxLength={500}
        placeholder={MEMO_PLACEHOLDER}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  )
}
