'use client'

import { useRef, useState } from 'react'
import { ImagePlus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'

const TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
export type PickedFile = { file: File; url: string }

export function AttachmentPicker({
  files,
  onChange,
  maxFiles,
  maxBytes,
}: {
  files: PickedFile[]
  onChange: (next: PickedFile[]) => void
  maxFiles: number
  maxBytes: number
}) {
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const addBtn = useRef<HTMLButtonElement>(null)

  function add(list: FileList | null) {
    const next = [...files]
    let rejected = false
    for (const f of Array.from(list ?? [])) {
      if (next.length >= maxFiles) break
      if (!TYPES.includes(f.type) || f.size > maxBytes) {
        rejected = true
        continue
      }
      next.push({ file: f, url: URL.createObjectURL(f) })
    }
    setError(rejected ? '장당 1MB 이하 PNG·JPG·GIF·WEBP만 올릴 수 있어요' : '')
    onChange(next)
    if (input.current) input.current.value = ''
  }

  function remove(i: number) {
    URL.revokeObjectURL(files[i]!.url)
    onChange(files.filter((_, j) => j !== i))
    addBtn.current?.focus()
  }

  return (
    <div className="space-y-2">
      {files.length > 0 && (
        <ul className="flex flex-wrap gap-3">
          {files.map((p, i) => (
            <li key={p.url} className="relative">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={p.url}
                alt={`사진 ${i + 1}`}
                className="size-16 rounded-md border object-cover"
              />
              <button
                type="button"
                aria-label={`사진 ${i + 1} 삭제`}
                onClick={() => remove(i)}
                className="absolute -top-3 -right-3 flex size-11 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <span className="flex size-5 items-center justify-center rounded-full bg-foreground text-background">
                  <X className="size-3" aria-hidden />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {files.length < maxFiles && (
        <Button
          ref={addBtn}
          type="button"
          variant="outline"
          className="min-h-11"
          onClick={() => input.current?.click()}
        >
          <ImagePlus className="size-4" aria-hidden />
          사진 추가
        </Button>
      )}
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        multiple
        tabIndex={-1}
        aria-hidden="true"
        className="sr-only"
        onChange={(e) => add(e.target.files)}
      />
      <p className="text-xs text-muted-foreground">PNG·JPG·GIF·WEBP, 장당 1MB, 최대 3장</p>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
