'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { Download, Lock, Upload } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import type { CompanyDocumentKind } from '@/generated/prisma/enums'
import { hasRole, type Role } from '@/lib/auth/roles'
import type { DocumentDto } from '@/lib/company-admin/documents'
import { COMPANY_DOCUMENT_KIND_LABELS } from '@/lib/company-admin/kinds'
import { COMPANY_ADMIN_SETTINGS_PATH } from '@/lib/deck-routes'
import { DocumentSheet, type DocumentDetail } from './document-sheet'
import { ExportDialog } from '../export/export-dialog'
import { DOCUMENTS_API, errorMessage, ExpiryText, requestJson, TOUCH } from './shared'
import { UploadDialog } from './upload-dialog'

type ListResponse = {
  documents: DocumentDto[]
  total: number
  matched: number
  counts: Partial<Record<CompanyDocumentKind, number>>
  allowedKinds: CompanyDocumentKind[]
  recommended: { kind: CompanyDocumentKind; optional: boolean; has: boolean }[]
  role: Role
}

const KINDS = Object.keys(COMPANY_DOCUMENT_KIND_LABELS) as CompanyDocumentKind[]

export function DocumentsView({
  spaceId,
  companyName,
}: {
  spaceId: string
  companyName: string | null
}) {
  const [exporting, setExporting] = useState(false)
  const pathname = usePathname()
  const params = useSearchParams()
  const q = params.get('q') ?? ''
  const kind = KINDS.find((k) => k === params.get('kind')) ?? null
  const docId = params.get('doc')

  const [data, setData] = useState<ListResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [text, setText] = useState(q)
  // 한글 조합 중에는 검색하지 않는다.
  const [composing, setComposing] = useState(false)
  const [upload, setUpload] = useState<{ previous?: DocumentDetail } | null>(null)

  // history API 는 Next 의 useSearchParams 와 동기화된다 — 서버 페이지를 다시 부르지 않는다.
  const setParam = useCallback(
    (key: string, value: string | null) => {
      const next = new URLSearchParams(window.location.search)
      if ((next.get(key) ?? '') === (value ?? '')) return
      if (value) next.set(key, value)
      else next.delete(key)
      const query = next.toString()
      window.history.replaceState(null, '', query ? `${pathname}?${query}` : pathname)
    },
    [pathname]
  )
  const search = useCallback((value: string) => setParam('q', value.trim()), [setParam])

  useEffect(() => {
    if (composing) return
    const timer = setTimeout(() => search(text), 300)
    return () => clearTimeout(timer)
  }, [text, composing, search])

  useEffect(() => {
    const controller = new AbortController()
    const query = new URLSearchParams()
    if (q) query.set('q', q)
    if (kind) query.set('kind', kind)
    requestJson<ListResponse>(
      `${DOCUMENTS_API}?${query}`,
      { signal: controller.signal },
      '서류를 불러오지 못했습니다'
    )
      .then((res) => {
        setData(res)
        setError(null)
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(errorMessage(e))
      })
    return () => controller.abort()
  }, [q, kind, reload])

  const admin = !!data && hasRole(data.role, 'ADMIN')
  const missing = data?.recommended.filter((r) => !r.optional && !r.has) ?? []
  const chips = data ? KINDS.filter((k) => data.counts[k] || k === kind) : []
  const options = data
    ? [
        { value: null, label: '전체', count: data.matched },
        ...chips.map((k) => ({
          value: k,
          label: COMPANY_DOCUMENT_KIND_LABELS[k],
          count: data.counts[k] ?? 0,
        })),
      ]
    : []

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">서류함</h1>
          <p className="text-sm text-muted-foreground">
            {[data && `${data.total}건`, companyName].filter(Boolean).join(' · ')}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button className={TOUCH} disabled={!data} onClick={() => setUpload({})}>
            <Upload />
            서류 올리기
          </Button>
          {admin && (
            <Button variant="outline" className={TOUCH} onClick={() => setExporting(true)}>
              <Download />
              전체 내보내기
            </Button>
          )}
        </div>
      </div>

      {missing.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 p-3 text-sm">
          <span>
            추천 서류 {missing.length}개가 아직 없습니다:{' '}
            {missing.map((m) => COMPANY_DOCUMENT_KIND_LABELS[m.kind]).join(', ')}
          </span>
          <Button asChild variant="outline" className={TOUCH}>
            <Link href={COMPANY_ADMIN_SETTINGS_PATH}>회사 유형 보기</Link>
          </Button>
        </div>
      )}

      <Input
        aria-label="서류 검색"
        placeholder="서류 이름·메모로 찾기"
        value={text}
        maxLength={100}
        onChange={(e) => setText(e.target.value)}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) search(text)
        }}
        onBlur={() => search(text)}
        className={`${TOUCH} md:max-w-72`}
      />

      {data && data.total > 0 && (
        <>
          <div className="hidden flex-wrap gap-2 md:flex" role="group" aria-label="문서 유형">
            {options.map((o) => (
              <Button
                key={o.value ?? 'all'}
                size="sm"
                variant={kind === o.value ? 'default' : 'outline'}
                aria-pressed={kind === o.value}
                onClick={() => setParam('kind', o.value)}
              >
                {o.label} {o.count}
              </Button>
            ))}
          </div>
          <div className="md:hidden">
            <Select
              value={kind ?? 'all'}
              onValueChange={(v) => setParam('kind', v === 'all' ? null : v)}
            >
              <SelectTrigger aria-label="문서 유형" className="w-full data-[size=default]:h-11">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {options.map((o) => (
                  <SelectItem key={o.value ?? 'all'} value={o.value ?? 'all'}>
                    문서 유형: {o.label} ({o.count})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </>
      )}

      {error && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            {error}
            <Button variant="outline" className={TOUCH} onClick={() => setReload((n) => n + 1)}>
              다시 시도
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {!data && !error && <p className="text-sm text-muted-foreground">불러오는 중</p>}

      {data && data.documents.length === 0 && (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 text-sm">
            {data.total === 0 ? (
              <>
                <p>아직 올린 서류가 없습니다</p>
                <Button className={TOUCH} onClick={() => setUpload({})}>
                  <Upload />첫 서류 올리기
                </Button>
              </>
            ) : (
              <>
                <p>{q ? `「${q}」에 맞는 서류가 없습니다` : '이 문서 유형의 서류가 없습니다'}</p>
                <Button
                  variant="outline"
                  className={TOUCH}
                  onClick={() => {
                    if (!q) return setParam('kind', null)
                    setText('')
                    search('')
                  }}
                >
                  {q ? '검색 지우기' : '전체 보기'}
                </Button>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {data && data.documents.length > 0 && (
        <>
          <div className="hidden rounded-md border md:block">
            <Table className="min-w-[900px] table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[150px]">분류</TableHead>
                  <TableHead>이름</TableHead>
                  <TableHead className="w-[110px]">발급일</TableHead>
                  <TableHead className="w-[180px]">만료일</TableHead>
                  <TableHead className="w-[80px]">민감</TableHead>
                  <TableHead className="w-[60px]">버전</TableHead>
                  <TableHead className="w-[140px]">
                    <span className="sr-only">열기</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.documents.map((d) => (
                  <TableRow key={d.id}>
                    <TableCell className="whitespace-normal">
                      {COMPANY_DOCUMENT_KIND_LABELS[d.kind]}
                    </TableCell>
                    <TableCell>
                      <p className="truncate font-medium" title={d.title}>
                        {d.title}
                      </p>
                      {d.memo && (
                        <p className="truncate text-xs text-muted-foreground" title={d.memo}>
                          {d.memo}
                        </p>
                      )}
                    </TableCell>
                    <TableCell className="tabular-nums">{d.issuedAt ?? '—'}</TableCell>
                    <TableCell>
                      <ExpiryText expiresAt={d.expiresAt} />
                    </TableCell>
                    <TableCell>
                      {d.sensitive ? (
                        <span className="inline-flex items-center gap-1">
                          <Lock className="size-4" />
                          민감
                        </span>
                      ) : (
                        '—'
                      )}
                    </TableCell>
                    <TableCell className="tabular-nums">v{d.version}</TableCell>
                    <TableCell>
                      {d.locked ? (
                        <button type="button" onClick={() => setParam('doc', d.id)}>
                          <Badge variant="secondary" className="cursor-pointer">
                            관리자만 열람
                          </Badge>
                        </button>
                      ) : (
                        <Button variant="outline" size="sm" onClick={() => setParam('doc', d.id)}>
                          열기
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <ul className="divide-y rounded-md border md:hidden">
            {data.documents.map((d) => (
              <li key={d.id} className="space-y-1 p-3 text-sm">
                <p className="flex items-center gap-1 font-medium break-all">
                  {d.title}
                  {d.sensitive && <Lock className="size-4 shrink-0" aria-label="민감" />}
                </p>
                {d.memo && <p className="line-clamp-1 text-muted-foreground">{d.memo}</p>}
                <p className="text-xs text-muted-foreground">
                  {COMPANY_DOCUMENT_KIND_LABELS[d.kind]} · 발급 {d.issuedAt ?? '—'} · v{d.version}
                </p>
                {d.expiresAt && (
                  <p className="text-xs text-muted-foreground">
                    만료 <ExpiryText expiresAt={d.expiresAt} />
                  </p>
                )}
                <Button
                  variant={d.locked ? 'secondary' : 'outline'}
                  className="min-h-11"
                  onClick={() => setParam('doc', d.id)}
                >
                  {d.locked ? (
                    <>
                      <Lock />
                      관리자만 열람
                    </>
                  ) : (
                    '열기'
                  )}
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}

      {docId && (
        <DocumentSheet
          key={docId}
          id={docId}
          onClose={() => setParam('doc', null)}
          onChanged={() => setReload((n) => n + 1)}
          onNewVersion={(previous) => {
            setParam('doc', null)
            setUpload({ previous })
          }}
        />
      )}
      {exporting && <ExportDialog spaceId={spaceId} onClose={() => setExporting(false)} />}
      {upload && data && (
        <UploadDialog
          allowedKinds={data.allowedKinds}
          isAdmin={admin}
          previous={upload.previous?.versions[0]}
          onClose={() => setUpload(null)}
          onUploaded={() => {
            setUpload(null)
            setReload((n) => n + 1)
          }}
        />
      )}
    </div>
  )
}
