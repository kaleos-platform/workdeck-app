'use client'

import { useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { getInquiryPublicFormPath } from '@/lib/deck-routes'

/** 삽입 스크립트 한 줄. source 는 선택(영문·숫자·_ 32자) */
export function buildEmbedSnippet(origin: string, uuid: string, source?: string): string {
  const src = source ? ` data-source="${source}"` : ''
  return `<script src="${origin}/inquiry/embed.js" data-form="${uuid}"${src} async></script>`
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
