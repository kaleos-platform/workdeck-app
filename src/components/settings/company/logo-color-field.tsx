'use client'

/* eslint-disable @next/next/no-img-element -- 업로드된 공개 URL 미리보기(고정 크기 로고) */
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'

// 로고 업로드(PNG·JPG, 1MB) + 강조색(색 선택 + #RRGGBB). 저장은 부모 폼이 한다.
export function LogoColorField({
  spaceId,
  logoUrl,
  accentColor,
  onLogoChange,
  onColorChange,
  hint,
  emptyColorHint,
}: {
  spaceId: string
  logoUrl: string
  accentColor: string
  onLogoChange: (url: string) => void
  onColorChange: (hex: string) => void
  hint: string
  emptyColorHint: string
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const validColor = /^#[0-9a-fA-F]{6}$/.test(accentColor)

  async function onFile(file: File | undefined) {
    if (!file) return
    setUploading(true)
    try {
      const form = new FormData()
      form.set('file', file)
      const res = await fetch(`/api/spaces/${spaceId}/brand-assets`, { method: 'POST', body: form })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        toast.error(data?.message ?? '로고를 올리지 못했습니다')
        return
      }
      onLogoChange(data.url)
    } catch {
      toast.error('네트워크 오류로 로고를 올리지 못했습니다')
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  return (
    <div className="space-y-2">
      <Label>로고 · 강조색</Label>
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-3">
          <div className="flex size-16 items-center justify-center overflow-hidden rounded-lg border border-dashed text-center text-xs text-muted-foreground">
            {logoUrl ? (
              <img src={logoUrl} alt="로고 미리보기" className="size-full object-contain" />
            ) : (
              <span>
                파일
                <br />
                올리기
              </span>
            )}
          </div>
          <div className="flex flex-col gap-1">
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg"
              className="hidden"
              aria-label="로고 파일"
              onChange={(e) => void onFile(e.target.files?.[0])}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={uploading}
              onClick={() => fileRef.current?.click()}
            >
              {uploading ? '올리는 중…' : logoUrl ? '로고 바꾸기' : '로고 올리기'}
            </Button>
            {logoUrl && (
              <Button type="button" variant="ghost" size="sm" onClick={() => onLogoChange('')}>
                로고 지우기
              </Button>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="color"
            aria-label="강조색 선택"
            value={validColor ? accentColor : '#000000'}
            onChange={(e) => onColorChange(e.target.value.toUpperCase())}
            className="size-8 cursor-pointer rounded-md border bg-transparent p-0.5"
          />
          <Input
            aria-label="강조색 값"
            className="w-28"
            placeholder="#RRGGBB"
            maxLength={7}
            value={accentColor}
            onChange={(e) => onColorChange(e.target.value)}
          />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">{hint}</p>
      {!accentColor && <p className="text-xs text-muted-foreground">{emptyColorHint}</p>}
    </div>
  )
}
