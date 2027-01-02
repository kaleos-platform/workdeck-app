'use client'

import { useCallback, useEffect, useState } from 'react'
import { Download, Lock } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import type { CompanyDocumentKind } from '@/generated/prisma/enums'
import { hasRole, type Role } from '@/lib/auth/roles'
import type { DocumentDto } from '@/lib/company-admin/documents'
import { COMPANY_DOCUMENT_KIND_LABELS } from '@/lib/company-admin/kinds'
import {
  DateFields,
  DOCUMENTS_API,
  errorMessage,
  MemoField,
  openDocumentFile,
  requestJson,
  TOUCH,
} from './shared'

export type DocumentDetail = {
  document: DocumentDto
  versions: DocumentDto[]
  allowedKinds: CompanyDocumentKind[]
  role: Role
}

type Props = {
  id: string
  onClose: () => void
  onChanged: () => void
  onNewVersion: (detail: DocumentDetail) => void
}

export function DocumentSheet({ id, onClose, onChanged, onNewVersion }: Props) {
  const [detail, setDetail] = useState<DocumentDetail | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(
    () =>
      requestJson<DocumentDetail>(`${DOCUMENTS_API}/${id}`, undefined, '서류를 불러오지 못했습니다')
        .then(setDetail)
        .catch((e) => setError(errorMessage(e))),
    [id]
  )
  useEffect(() => {
    void load()
  }, [load])

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg" aria-describedby={undefined}>
        <SheetHeader className="pr-10">
          <SheetTitle className="break-words">{detail?.document.title ?? '서류'}</SheetTitle>
        </SheetHeader>
        <div className="space-y-4 px-4 pb-6">
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {!detail && !error && <p className="text-sm text-muted-foreground">불러오는 중</p>}
          {detail && (
            <DetailBody
              key={detail.document.id}
              detail={detail}
              onError={setError}
              onSaved={() => {
                void load()
                onChanged()
              }}
              onDeleted={() => {
                onChanged()
                onClose()
              }}
              onNewVersion={() => onNewVersion(detail)}
            />
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

function DetailBody({
  detail,
  onError,
  onSaved,
  onDeleted,
  onNewVersion,
}: {
  detail: DocumentDetail
  onError: (message: string | null) => void
  onSaved: () => void
  onDeleted: () => void
  onNewVersion: () => void
}) {
  const { document: doc, versions, role } = detail
  const admin = hasRole(role, 'ADMIN')
  const [form, setForm] = useState({
    kind: doc.kind,
    title: doc.title,
    issuedAt: doc.issuedAt ?? '',
    expiresAt: doc.expiresAt ?? '',
    memo: doc.memo ?? '',
    sensitive: doc.sensitive,
  })
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)
  const isImage = !doc.locked && !!doc.mimeType?.startsWith('image/')

  // 미리보기 링크는 시트를 열 때 한 번만 받는다 — 민감 서류는 받을 때마다 열람 기록이 남는다.
  useEffect(() => {
    if (!isImage) return
    const controller = new AbortController()
    requestJson<{ url: string }>(`${DOCUMENTS_API}/${doc.id}/url?action=VIEW`, {
      signal: controller.signal,
    })
      .then((r) => setPreview(r.url))
      .catch(() => {})
    return () => controller.abort()
  }, [doc.id, isImage])

  const set = (patch: Partial<typeof form>) => {
    setSaved(false)
    setForm((f) => ({ ...f, ...patch }))
  }
  const run = (task: Promise<unknown>) => {
    onError(null)
    return task.catch((e) => onError(errorMessage(e)))
  }

  if (doc.locked) {
    return (
      <>
        <Badge variant="secondary">{COMPANY_DOCUMENT_KIND_LABELS[doc.kind]}</Badge>
        <p className="flex items-center gap-2 text-sm">
          <Lock className="size-4" />
          민감 서류입니다. OWNER·ADMIN만 열 수 있습니다.
        </p>
      </>
    )
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    await run(
      requestJson(`${DOCUMENTS_API}/${doc.id}`, {
        method: 'PATCH',
        body: {
          kind: form.kind,
          title: form.title.trim(),
          issuedAt: form.issuedAt || null,
          expiresAt: form.expiresAt || null,
          memo: form.memo.trim() || null,
          ...(admin && { sensitive: form.sensitive }),
        },
      }).then(() => {
        setSaved(true)
        onSaved()
      })
    )
    setSaving(false)
  }

  const kinds = detail.allowedKinds.includes(doc.kind)
    ? detail.allowedKinds
    : [...detail.allowedKinds, doc.kind]

  return (
    <>
      {doc.sensitive && (
        <Badge variant="secondary">
          <Lock />
          민감
        </Badge>
      )}
      <div className="flex min-h-32 items-center justify-center rounded-md border border-dashed bg-muted/40 p-2">
        {preview ? (
          // eslint-disable-next-line @next/next/no-img-element -- 60초 서명 URL
          <img src={preview} alt={`${doc.title} 미리보기`} className="max-h-72 max-w-full" />
        ) : (
          <span className="text-sm break-all text-muted-foreground">{doc.fileName}</span>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button className={TOUCH} onClick={() => run(openDocumentFile(doc.id, 'VIEW'))}>
          열기
        </Button>
        <Button
          variant="outline"
          className={TOUCH}
          onClick={() => run(openDocumentFile(doc.id, 'DOWNLOAD'))}
        >
          <Download />
          내려받기
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        누를 때마다 권한을 확인하고 60초짜리 새 링크를 만듭니다.
        {doc.sensitive && ' 링크 발급은 기록에 남습니다.'}
      </p>
      <form onSubmit={save} className="space-y-4">
        <div className="space-y-1.5">
          <Label>분류</Label>
          <Select value={form.kind} onValueChange={(v) => set({ kind: v as CompanyDocumentKind })}>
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
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="doc-title">제목</Label>
          <Input
            id="doc-title"
            value={form.title}
            maxLength={100}
            onChange={(e) => set({ title: e.target.value })}
            className={TOUCH}
          />
        </div>
        <DateFields
          issuedAt={form.issuedAt}
          expiresAt={form.expiresAt}
          onChange={(key, v) => set({ [key]: v })}
        />
        <MemoField value={form.memo} onChange={(memo) => set({ memo })} />
        {admin && (
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <Checkbox
              checked={form.sensitive}
              onCheckedChange={(v) => set({ sensitive: v === true })}
            />
            민감 서류
          </label>
        )}
        <div className="flex items-center gap-2">
          <Button type="submit" className={TOUCH} disabled={saving || !form.title.trim()}>
            저장
          </Button>
          {saved && (
            <span role="status" className="text-sm text-muted-foreground">
              저장했습니다
            </span>
          )}
        </div>
      </form>
      <div className="space-y-2">
        <h3 className="font-semibold">버전</h3>
        <ul className="divide-y rounded-md border">
          {versions.map((v, i) => (
            <li key={v.id} className="flex items-center gap-2 p-2 text-sm">
              <span className="font-semibold">v{v.version}</span>
              <span className="flex-1 text-muted-foreground">
                {i === 0 && '현재 · '}
                {v.issuedAt ?? v.createdAt.slice(0, 10)}
              </span>
              <Button
                variant="outline"
                size="sm"
                className="min-h-11 md:min-h-8"
                aria-label={`v${v.version} 내려받기`}
                onClick={() => run(openDocumentFile(v.id, 'DOWNLOAD'))}
              >
                내려받기
              </Button>
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-wrap justify-between gap-2">
        <Button variant="outline" className={TOUCH} onClick={onNewVersion}>
          새 버전 올리기
        </Button>
        {admin && (
          <Button variant="outline" className={TOUCH} onClick={() => setConfirmDelete(true)}>
            삭제
          </Button>
        )}
      </div>
      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>이 서류를 삭제할까요?</AlertDialogTitle>
            <AlertDialogDescription>
              이전 버전까지 모두 지웁니다. 되돌릴 수 없습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              onClick={() =>
                run(requestJson(`${DOCUMENTS_API}/${doc.id}`, { method: 'DELETE' }).then(onDeleted))
              }
            >
              삭제
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
