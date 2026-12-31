'use client'

import { useEffect, useState } from 'react'
import { ChevronLeft, FileDown, Package } from 'lucide-react'
import { toast } from 'sonner'

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { useBelowSm } from '@/hooks/use-below-sm'
import { PreviewOrderCard } from './preview-order-card'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

type SplitMode = 'order' | 'option'

type MethodPreview = {
  shippingMethodId: string
  methodName: string
  splitMode: SplitMode
  totalOrders: number
  totalRows: number
  headers: string[]
  columnFields: { column: string; field: string | null }[]
  sampleRows: Record<string, string | number>[]
}

type BundlePreview = {
  methods: MethodPreview[]
  totalOrders: number
  methodCount: number
}

type DeliveryFileDialogProps = {
  batchId: string
  disabled?: boolean
  registration?: boolean
  /** 파일 생성·다운로드 성공 후 호출 (다이얼로그가 닫힌 뒤 실행) */
  onGenerated?: () => void
}

const SAMPLE_LIMIT = 5

export function DeliveryFileDialog({
  batchId,
  disabled,
  onGenerated,
  registration,
}: DeliveryFileDialogProps) {
  const mobile = useBelowSm()
  const [open, setOpen] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [preview, setPreview] = useState<BundlePreview | null>(null)

  // 다이얼로그 열릴 때 자동으로 preview 요청
  useEffect(() => {
    if (!open) {
      setPreview(null)
      return
    }
    let cancelled = false
    setPreviewing(true)
    fetch('/api/sh/shipping/generate-file/bundle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ batchId, preview: true }),
    })
      .then(async (res) => {
        if (!res.ok) {
          const data = await res.json().catch(() => ({}))
          throw new Error(data?.message ?? '미리보기 실패')
        }
        return (await res.json()) as BundlePreview
      })
      .then((data) => {
        if (!cancelled) setPreview(data)
      })
      .catch((err) => {
        if (!cancelled) {
          toast.error(err instanceof Error ? err.message : '미리보기 실패')
          setOpen(false)
        }
      })
      .finally(() => {
        if (!cancelled) setPreviewing(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, batchId])

  async function handleGenerate() {
    setGenerating(true)
    try {
      const res = await fetch('/api/sh/shipping/generate-file/bundle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ batchId }),
      })

      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.message ?? '파일 생성 실패')
      }

      const blob = await res.blob()
      const disposition = res.headers.get('Content-Disposition') ?? ''
      const filenameMatch = disposition.match(/filename="?([^"]+)"?/)
      const filename = filenameMatch ? decodeURIComponent(filenameMatch[1]) : '배송파일'

      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)

      toast.success('배송 파일이 다운로드되었습니다')
      setOpen(false)
      onGenerated?.()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '파일 생성 실패')
    } finally {
      setGenerating(false)
    }
  }

  const totalRows = preview?.methods.reduce((s, m) => s + m.totalRows, 0) ?? 0
  const isMulti = (preview?.methodCount ?? 0) > 1

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" disabled={disabled}>
          <FileDown className="mr-1 h-4 w-4" />
          배송 파일 생성
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] max-w-[90vw] min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] max-sm:p-4">
        <DialogHeader className="min-w-0 max-sm:px-5">
          <DialogTitle>배송 파일 미리보기</DialogTitle>
          <DialogDescription>
            배치 안 주문의 배송 방식별로 파일이 자동 분할됩니다. 단일 방식이면 .xlsx, 2개 이상이면
            .zip 으로 다운로드됩니다.
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 min-w-0 overflow-y-auto">
          {previewing && !preview && (
            <div className="py-8 text-center text-sm text-muted-foreground">
              미리보기를 불러오는 중...
            </div>
          )}

          {preview && (
            <div className="min-w-0 space-y-4 py-2">
              <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                <span>
                  총 주문 <strong className="text-foreground">{preview.totalOrders}건</strong>
                </span>
                <span>·</span>
                <span>
                  배송 방식 <strong className="text-foreground">{preview.methodCount}개</strong>
                </span>
                <span>·</span>
                <span>
                  생성 행 합계 <strong className="text-foreground">{totalRows}행</strong>
                </span>
              </div>

              {registration && mobile ? (
                <MethodSamples methods={preview.methods} />
              ) : (
                <div className="min-w-0 space-y-4 pr-1">
                  {preview.methods.map((m) => (
                    <MethodPreviewCard key={m.shippingMethodId} method={m} />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        <DialogFooter className="min-w-0 max-sm:[&_button]:min-h-11 max-sm:[&_button]:whitespace-normal">
          <Button variant="outline" onClick={() => setOpen(false)} disabled={generating}>
            <ChevronLeft className="mr-1 h-4 w-4" />
            취소
          </Button>
          <Button onClick={handleGenerate} disabled={generating || !preview}>
            <FileDown className="mr-1 h-4 w-4" />
            {generating
              ? '생성 중...'
              : isMulti
                ? `전체 ${totalRows}행 다운로드 (.zip)`
                : `전체 ${totalRows}행 다운로드 (.xlsx)`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function MethodPreviewCard({ method }: { method: MethodPreview }) {
  return (
    <div className="min-w-0 rounded-md border">
      <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-3 py-2 text-xs">
        <Package className="h-3.5 w-3.5 text-muted-foreground" />
        <strong className="min-w-0 text-sm break-all">{method.methodName}</strong>
        <span className="text-muted-foreground">·</span>
        <span>
          {method.totalOrders}주문 → {method.totalRows}행
        </span>
        <span className="text-muted-foreground">·</span>
        <span>{method.splitMode === 'option' ? '옵션당 1행' : '주문당 1행'}</span>
      </div>
      <div className="min-w-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="sticky left-0 z-10 w-10 bg-background text-xs">#</TableHead>
              {method.headers.map((h, i) => (
                <TableHead key={i} className="text-xs whitespace-nowrap">
                  {h || `컬럼${i + 1}`}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {method.sampleRows.slice(0, SAMPLE_LIMIT).map((row, ri) => (
              <TableRow key={ri}>
                <TableCell className="sticky left-0 bg-background text-xs text-muted-foreground">
                  {ri + 1}
                </TableCell>
                {method.columnFields.map((col, ci) => (
                  <TableCell key={ci} className="text-xs">
                    <div className="max-w-[240px] truncate" title={String(row[col.column] ?? '')}>
                      {String(row[col.column] ?? '')}
                    </div>
                  </TableCell>
                ))}
              </TableRow>
            ))}
            {method.sampleRows.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={method.headers.length + 1}
                  className="text-center text-xs text-muted-foreground"
                >
                  생성될 행이 없습니다
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
      {method.totalRows > method.sampleRows.length && (
        <div className="border-t bg-muted/20 px-3 py-1.5 text-xs text-muted-foreground">
          미리보기 {method.sampleRows.length}행 / 전체 {method.totalRows}행
        </div>
      )}
    </div>
  )
}

function MethodSamples({ methods }: { methods: MethodPreview[] }) {
  return (
    <Accordion type="single" collapsible defaultValue={methods[0]?.shippingMethodId}>
      {methods.map((method) => (
        <AccordionItem key={method.shippingMethodId} value={method.shippingMethodId}>
          <AccordionTrigger
            className="min-h-11 min-w-0 items-center gap-2 py-3"
            onClick={({ currentTarget }) => {
              // 앞 방식이 접힌 뒤에도 새 방식의 첫 행부터 볼 수 있게 한다.
              if (currentTarget.getAttribute('aria-expanded') === 'false') {
                requestAnimationFrame(() => currentTarget.scrollIntoView?.({ block: 'start' }))
              }
            }}
          >
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <strong className="block font-semibold">{method.methodName}</strong>
              <span className="text-xs font-normal text-muted-foreground">
                {method.totalOrders}주문 → {method.totalRows}행 ·{' '}
                {method.splitMode === 'option' ? '옵션당 1행' : '주문당 1행'}
              </span>
            </span>
          </AccordionTrigger>
          <AccordionContent className="space-y-2 data-[state=closed]:animate-none data-[state=open]:animate-none">
            {!method.sampleRows.length && (
              <p className="text-xs text-muted-foreground">생성될 행이 없습니다</p>
            )}
            {method.sampleRows.slice(0, SAMPLE_LIMIT).map((row, index) => {
              // 양식의 열 이름은 바뀔 수 있어 표시할 필드는 서버가 준 식별자로 찾는다.
              const read = (field: string) => {
                const col = method.columnFields.find((c) => c.field === field)
                return col ? String(row[col.column] ?? '') : undefined
              }
              return (
                <PreviewOrderCard
                  key={index}
                  index={index}
                  recipient={read('recipientName')}
                  phone={read('phone')}
                  address={read('fullAddress')}
                  product={read('productName')}
                  quantity={read('productQuantity')}
                  detailLabel="출력 열 전체 보기"
                  details={method.columnFields.map(({ column }, i) => [
                    method.headers[i] || '컬럼' + (i + 1),
                    String(row[column] ?? ''),
                  ])}
                />
              )
            })}
            {method.totalRows > Math.min(SAMPLE_LIMIT, method.sampleRows.length) && (
              <p className="text-xs text-muted-foreground">
                미리보기 {Math.min(SAMPLE_LIMIT, method.sampleRows.length)}행 / 전체{' '}
                {method.totalRows}행
              </p>
            )}
          </AccordionContent>
        </AccordionItem>
      ))}
    </Accordion>
  )
}
