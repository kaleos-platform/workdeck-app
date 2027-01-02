'use client'

import { useEffect, useRef, useState } from 'react'
import { Download } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  EXPORT_CONCURRENCY,
  exportCsv,
  type ExportItem,
  type ExportManifest,
  splitBundles,
  zipPaths,
} from '@/lib/company-admin/export'
import { errorMessage, requestJson, TOUCH } from '../documents/shared'

const API = '/api/company-admin/export'

type Progress = { done: number; total: number; running: boolean; failed: number }

const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)}MB`

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  // 바로 해제하면 Safari 가 내려받기를 시작하지 못한다.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** 서류 내보내기 — zip 은 브라우저에서 만든다. 파일 URL 은 받기 직전에 하나씩 발급받는다. */
export function ExportDialog({ spaceId, onClose }: { spaceId: string; onClose: () => void }) {
  const [manifest, setManifest] = useState<ExportManifest | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [includeOld, setIncludeOld] = useState(true)
  const [progress, setProgress] = useState<Record<number, Progress>>({})
  const [failed, setFailed] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const closed = useRef(false)

  useEffect(() => {
    closed.current = false
    let ignore = false
    requestJson<ExportManifest>(
      API,
      { method: 'POST', body: { spaceId } },
      '서류 목록을 불러오지 못했습니다'
    )
      .then((res) => {
        if (!ignore) setManifest(res)
      })
      .catch((e) => {
        if (!ignore) setError(errorMessage(e))
      })
    return () => {
      ignore = true
      closed.current = true
    }
  }, [spaceId])

  const documents = manifest?.documents.filter((d) => includeOld || d.latest) ?? []
  const byId = new Map(documents.map((d) => [d.id, d]))
  const paths = zipPaths(documents)
  const bundles = manifest ? (includeOld ? manifest.bundles : splitBundles(documents)) : []
  const failedItems = documents.filter((d) => failed[d.id])
  const hasOld = manifest?.documents.some((d) => !d.latest)

  const fileUrl = async (documentId: string) =>
    (
      await requestJson<{ url: string }>(
        `${API}/file`,
        { method: 'POST', body: { spaceId, exportId: manifest!.exportId, documentId } },
        '파일 링크를 받지 못했습니다'
      )
    ).url

  const clearFailed = (id: string) =>
    setFailed((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })

  async function downloadOne(id: string) {
    try {
      window.location.assign(await fileUrl(id))
      clearFailed(id)
    } catch (e) {
      setFailed((prev) => ({ ...prev, [id]: errorMessage(e) }))
    }
  }

  async function downloadZip(index: number, ids: string[], name: string) {
    setBusy(true)
    try {
      const JSZip = (await import('jszip')).default
      const zip = new JSZip()
      const missed = new Set<string>()
      const queue = [...ids]
      let done = 0
      const report = (running: boolean) =>
        setProgress((prev) => ({
          ...prev,
          [index]: { done, total: ids.length, running, failed: missed.size },
        }))
      report(true)
      const worker = async () => {
        for (let id = queue.shift(); id && !closed.current; id = queue.shift()) {
          try {
            const res = await fetch(await fileUrl(id))
            // 만료된 링크의 오류 본문을 파일로 담지 않는다.
            if (!res.ok) throw new Error('파일을 받지 못했습니다')
            const data = await res.arrayBuffer()
            // 잘린 응답을 성공으로 세지 않는다.
            if (data.byteLength !== byId.get(id)?.sizeBytes)
              throw new Error('파일을 받지 못했습니다')
            zip.file(paths.get(id)!, data)
            done++
            clearFailed(id)
          } catch (e) {
            missed.add(id)
            const message = e instanceof TypeError ? '연결이 끊겼습니다' : errorMessage(e)
            setFailed((prev) => ({ ...prev, [id!]: message }))
          }
          report(true)
        }
      }
      await Promise.all(Array.from({ length: EXPORT_CONCURRENCY }, worker))
      if (closed.current) return
      if (done > 0) {
        zip.file(
          '목록.csv',
          exportCsv(
            ids.map((id) => byId.get(id)!),
            paths,
            missed
          )
        )
        save(await zip.generateAsync({ type: 'blob' }), name)
      }
      report(false)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const row = (d: ExportItem, note: string | undefined, label: string) => (
    <li key={d.id} className="flex items-center justify-between gap-2 py-1.5">
      <span className="min-w-0 break-all">
        {paths.get(d.id)}
        {note && <span className="block text-xs text-muted-foreground">{note}</span>}
      </span>
      <Button
        variant="outline"
        size="sm"
        className="min-h-11 shrink-0 md:min-h-8"
        aria-label={`${d.title} ${label}`}
        onClick={() => downloadOne(d.id)}
      >
        {label}
      </Button>
    </li>
  )

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>서류 내보내기</DialogTitle>
          <DialogDescription>
            zip 하나에 파일 500개·200MB까지 담고, 넘으면 나눠 받습니다. 목록.csv를 함께 넣습니다.
          </DialogDescription>
        </DialogHeader>

        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {!manifest && !error && <p className="text-sm text-muted-foreground">불러오는 중</p>}
        {manifest && documents.length === 0 && <p className="text-sm">내보낼 서류가 없습니다</p>}

        {documents.length > 0 && (
          <div className="min-w-0 space-y-4 text-sm">
            <p className="tabular-nums">
              서류 {documents.length}개 ·{' '}
              {megabytes(documents.reduce((n, d) => n + d.sizeBytes, 0))} · zip {bundles.length}개
            </p>
            {hasOld && (
              <label className="flex min-h-11 items-center gap-2 md:min-h-0">
                <Checkbox
                  checked={includeOld}
                  disabled={busy}
                  onCheckedChange={(v) => {
                    setIncludeOld(v === true)
                    setProgress({})
                  }}
                />
                이전 버전도 포함
              </label>
            )}

            <ul className="divide-y rounded-md border">
              {bundles.map((ids, i) => {
                const name = `서류_${i + 1}of${bundles.length}.zip`
                const p = progress[i]
                return (
                  <li key={name} className="flex flex-wrap items-center justify-between gap-2 p-3">
                    <div className="min-w-0">
                      <p className="font-medium">{name}</p>
                      <p className="text-xs text-muted-foreground tabular-nums">
                        {ids.length}개 ·{' '}
                        {megabytes(ids.reduce((n, id) => n + (byId.get(id)?.sizeBytes ?? 0), 0))}
                      </p>
                      {p && (
                        <p role="status" className="text-xs tabular-nums">
                          {p.running ? `${p.done}/${p.total} 받는 중` : `${p.done}/${p.total} 받음`}
                          {p.failed > 0 && ` · ${p.failed}개 실패`}
                        </p>
                      )}
                    </div>
                    <Button
                      className={TOUCH}
                      disabled={busy}
                      onClick={() => downloadZip(i, ids, name)}
                    >
                      <Download />
                      zip {i + 1}/{bundles.length} 받기
                    </Button>
                  </li>
                )
              })}
            </ul>

            {failedItems.length > 0 && (
              <section aria-label="받지 못한 파일" className="space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-medium">받지 못한 파일 {failedItems.length}개</h3>
                  <Button
                    variant="outline"
                    className={TOUCH}
                    disabled={busy}
                    onClick={() =>
                      downloadZip(
                        bundles.length,
                        failedItems.map((d) => d.id),
                        '서류_다시받기.zip'
                      )
                    }
                  >
                    실패한 파일만 zip 받기
                  </Button>
                </div>
                {progress[bundles.length]?.running && <p role="status">받는 중</p>}
                <ul className="divide-y">
                  {failedItems.map((d) => row(d, failed[d.id], '다시 받기'))}
                </ul>
              </section>
            )}

            <details>
              <summary className="cursor-pointer py-3 md:py-1.5">
                파일별 개별 다운로드 목록 ({documents.length}개)
              </summary>
              <ul className="divide-y">{documents.map((d) => row(d, undefined, '받기'))}</ul>
            </details>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
