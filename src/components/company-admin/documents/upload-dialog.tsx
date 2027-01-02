'use client'

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type { CompanyDocumentKind } from '@/generated/prisma/enums'
import type { DocumentDto } from '@/lib/company-admin/documents'
import { COMPANY_DOCUMENT_KIND_LABELS, SENSITIVE_DEFAULT_KINDS } from '@/lib/company-admin/kinds'
import {
  COMPANY_ALLOWED_MIME,
  COMPANY_FILE_MAX_BYTES,
  COMPANY_FILES_BUCKET,
} from '@/lib/company-admin/policy'
import { createClient } from '@/lib/supabase/client'
import { DateFields, DOCUMENTS_API, errorMessage, MemoField, requestJson, TOUCH } from './shared'

function fileError(file: File) {
  if (!(COMPANY_ALLOWED_MIME as readonly string[]).includes(file.type)) {
    return 'PDF·PNG·JPG·WEBP 파일만 올릴 수 있습니다'
  }
  if (file.size > COMPANY_FILE_MAX_BYTES) return '파일은 20MB 이하만 올릴 수 있습니다'
  return null
}

type Props = {
  allowedKinds: CompanyDocumentKind[]
  isAdmin: boolean
  /** 있으면 이 서류의 새 버전 */
  previous?: DocumentDto
  onClose: () => void
  onUploaded: () => void
}

export function UploadDialog({ allowedKinds, isAdmin, previous, onClose, onUploaded }: Props) {
  const [file, setFile] = useState<File | null>(null)
  const [kind, setKind] = useState<CompanyDocumentKind>(previous?.kind ?? 'CONTRACT')
  const [title, setTitle] = useState(previous?.title ?? '')
  const [dates, setDates] = useState({ issuedAt: '', expiresAt: '' })
  const [memo, setMemo] = useState(previous?.memo ?? '')
  const [sensitive, setSensitive] = useState<boolean | null>(null)
  const [progress, setProgress] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const kinds = allowedKinds.includes(kind) ? allowedKinds : [...allowedKinds, kind]
  const defaultSensitive =
    previous && previous.kind === kind ? previous.sensitive : SENSITIVE_DEFAULT_KINDS.includes(kind)
  const checked = previous?.sensitive || (sensitive ?? defaultSensitive)
  const blocked = !isAdmin && defaultSensitive
  const invalidFile = file && fileError(file)
  const ready = file && !invalidFile && title.trim() && !blocked && !progress

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!file || !ready) return
    setError(null)
    try {
      setProgress('준비하는 중')
      const issued = await requestJson<{ id: string; path: string; token: string }>(
        `${DOCUMENTS_API}/upload-url`,
        {
          method: 'POST',
          body: {
            kind,
            title: title.trim(),
            memo: memo.trim() || null,
            fileName: file.name.slice(-200),
            mimeType: file.type,
            sizeBytes: file.size,
            issuedAt: dates.issuedAt || null,
            expiresAt: dates.expiresAt || null,
            sensitive: checked,
            supersedesId: previous?.id ?? null,
          },
        }
      )
      setProgress('파일을 올리는 중')
      const { error: uploadError } = await createClient()
        .storage.from(COMPANY_FILES_BUCKET)
        .uploadToSignedUrl(issued.path, issued.token, file, { contentType: file.type })
      if (uploadError) throw new Error('파일을 올리지 못했습니다. 다시 시도해 주세요')
      setProgress('확인하는 중')
      await requestJson(`${DOCUMENTS_API}/${issued.id}/confirm`, { method: 'POST' })
      onUploaded()
    } catch (err) {
      setError(errorMessage(err))
      setProgress(null)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !progress && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{previous ? '새 버전 올리기' : '서류 올리기'}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="doc-file">파일 (PDF·이미지, 20MB 이하)</Label>
            <Input
              id="doc-file"
              type="file"
              accept={COMPANY_ALLOWED_MIME.join(',')}
              aria-invalid={!!invalidFile}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="min-h-11"
            />
            {invalidFile && (
              <p role="alert" className="text-sm text-destructive">
                {invalidFile}
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label>분류</Label>
            <Select value={kind} onValueChange={(v) => setKind(v as CompanyDocumentKind)}>
              <SelectTrigger
                aria-label="분류"
                className="w-full data-[size=default]:h-11 md:data-[size=default]:h-9"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {kinds.map((k) => (
                  <SelectItem key={k} value={k}>
                    {COMPANY_DOCUMENT_KIND_LABELS[k]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {blocked && (
              <p className="text-sm text-destructive">
                이 분류는 민감 서류라 OWNER·ADMIN만 올릴 수 있습니다.
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="doc-title">제목</Label>
            <Input
              id="doc-title"
              value={title}
              maxLength={100}
              placeholder="예: 사무실 임대차계약서"
              onChange={(e) => setTitle(e.target.value)}
              className={TOUCH}
            />
          </div>
          <DateFields {...dates} onChange={(key, v) => setDates((d) => ({ ...d, [key]: v }))} />
          <MemoField value={memo} onChange={setMemo} />
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <Checkbox
              checked={checked}
              disabled={!isAdmin || previous?.sensitive}
              onCheckedChange={(v) => setSensitive(v === true)}
            />
            민감 서류로 표시
            <span className="text-muted-foreground">
              {isAdmin ? '민감 분류는 기본으로 켜집니다' : '관리자만 바꿀 수 있습니다'}
            </span>
          </label>
          <p className="rounded-md border bg-muted/40 p-3 text-sm">
            주민등록번호 뒷자리는 가린 사본을 올려 주세요.
          </p>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {progress && (
              <span role="status" className="mr-auto flex items-center gap-1 text-sm">
                <Loader2 className="size-4 animate-spin" />
                {progress}
              </span>
            )}
            <Button
              type="button"
              variant="outline"
              className={TOUCH}
              disabled={!!progress}
              onClick={onClose}
            >
              취소
            </Button>
            <Button type="submit" className={TOUCH} disabled={!ready}>
              올리기
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
