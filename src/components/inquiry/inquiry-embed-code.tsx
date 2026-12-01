'use client'

import { useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { getInquiryPublicFormPath } from '@/lib/deck-routes'

/** 삽입 스크립트 한 줄. source 는 선택(영문·숫자·_ 32자) */
export type EmbedMode = 'launcher' | 'inline'

export function buildEmbedSnippet(
  origin: string,
  uuid: string,
  source?: string,
  mode: EmbedMode = 'inline'
): string {
  const src = source ? ` data-source="${source}"` : ''
  const m = mode === 'launcher' ? ' data-mode="launcher"' : ''
  return `<script src="${origin}/inquiry/embed.js" data-form="${uuid}"${m}${src} async></script>`
}

/** 삽입 방식 선택 + 해당 스니펫 복사. 기본은 떠 있는 버튼 */
export function EmbedSnippetPicker({
  origin,
  uuid,
  source,
  showCode = false,
  showCopy = true,
  mode: controlledMode,
  onModeChange,
}: {
  origin: string
  uuid: string
  source?: string
  showCode?: boolean
  /** false 면 복사 버튼을 그리지 않는다(접힌 줄에 따로 있을 때) */
  showCopy?: boolean
  /** 주면 방식 상태를 부모가 쥔다(접어도 유지) */
  mode?: EmbedMode
  onModeChange?: (mode: EmbedMode) => void
}) {
  const [innerMode, setInnerMode] = useState<EmbedMode>('launcher')
  const mode = controlledMode ?? innerMode
  const setMode = onModeChange ?? setInnerMode
  const text = buildEmbedSnippet(origin, uuid, source, mode)
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <select
        aria-label="삽입 방식"
        value={mode}
        onChange={(e) => setMode(e.target.value as EmbedMode)}
        className="h-8 rounded-md border bg-background px-2 text-sm"
      >
        <option value="launcher">떠 있는 버튼(추천)</option>
        <option value="inline">페이지 안에 넣기</option>
      </select>
      {showCode && (
        <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1.5 text-xs">{text}</code>
      )}
      {showCopy && <CopyButton label="삽입 코드 복사" text={text} />}
    </div>
  )
}

export function buildPublicFormUrl(origin: string, uuid: string): string {
  return `${origin}${getInquiryPublicFormPath(uuid)}`
}

export function CopyButton({
  text,
  label,
  size = 'sm',
}: {
  text: string
  label: string
  size?: 'sm' | 'default'
}) {
  const [copied, setCopied] = useState(false)
  return (
    <Button
      type="button"
      variant="outline"
      size={size}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        } catch {
          window.prompt('복사해서 사용하세요', text)
        }
      }}
    >
      {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
      {copied ? '복사됨' : label}
    </Button>
  )
}
