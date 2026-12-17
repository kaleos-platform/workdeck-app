'use client'

import { useState, useEffect, useCallback } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Checkbox } from '@/components/ui/checkbox'
import { Loader2, Play, Square } from 'lucide-react'
import { cn } from '@/lib/utils'

type CollectionRunStatus =
  | 'COMPLETED'
  | 'FAILED'
  | 'RUNNING'
  | 'PENDING'
  | 'DOWNLOADING'
  | 'PARSING'

type UploadInfo = {
  fileName: string
  periodStart: string
  periodEnd: string
  totalRows: number | null
  insertedRows: number | null
  duplicateRows: number | null
}

type CollectionRun = {
  id: string
  status: CollectionRunStatus
  triggeredBy: string
  startedAt: string | null
  completedAt: string | null
  error: string | null
  upload: UploadInfo | null
  createdAt: string
}

const STATUS_CONFIG: Record<CollectionRunStatus, { label: string; className: string }> = {
  COMPLETED: {
    label: '완료',
    className: 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400',
  },
  FAILED: {
    label: '실패',
    className: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400',
  },
  RUNNING: {
    label: '실행 중',
    className: 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-400',
  },
  PENDING: {
    label: '대기',
    className: 'bg-gray-100 text-gray-800 dark:bg-gray-900/30 dark:text-gray-400',
  },
  DOWNLOADING: {
    label: '다운로드 중',
    className: 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-400',
  },
  PARSING: {
    label: '파싱 중',
    className: 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-400',
  },
}

const TRIGGER_CONFIG: Record<string, { label: string; className: string }> = {
  manual: {
    label: '수동',
    className: 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-400',
  },
  scheduled: {
    label: '자동',
    className: 'bg-purple-100 text-purple-800 dark:bg-purple-900/30 dark:text-purple-400',
  },
  file: {
    label: '파일',
    className: 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400',
  },
  api: { label: 'API', className: 'bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-300' },
}

function formatDateTime(dateStr: string): string {
  const date = new Date(dateStr)
  return date.toLocaleString('ko-KR', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds}초`
  const minutes = Math.floor(seconds / 60)
  const remainSeconds = seconds % 60
  return `${minutes}분 ${remainSeconds}초`
}

function formatDate(dateStr: string): string {
  const date = new Date(dateStr)
  return date.toLocaleDateString('ko-KR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
}

const ACTIVE_STATUSES = ['PENDING', 'RUNNING', 'DOWNLOADING', 'PARSING']

export function CollectionHistory() {
  const [runs, setRuns] = useState<CollectionRun[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [isTriggering, setIsTriggering] = useState(false)
  const [isCancelling, setIsCancelling] = useState(false)
  // 수동 수집 작업 선택 (판매는 수동 제외 — 노출 안 함)
  const [scopePopoverOpen, setScopePopoverOpen] = useState(false)
  const [collectAds, setCollectAds] = useState(true)
  const [collectInventory, setCollectInventory] = useState(true)

  // 진행 중인 작업 확인
  const activeRun = runs.find((r) => ACTIVE_STATUSES.includes(r.status))
  const hasActiveRun = Boolean(activeRun)

  const fetchRuns = useCallback(async () => {
    try {
      const res = await fetch('/api/collection/runs')
      if (!res.ok) throw new Error()
      const data = await res.json()
      setRuns(Array.isArray(data) ? data : (data.runs ?? []))
    } catch {
      // 조용히 실패
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchRuns()
  }, [fetchRuns])

  // 진행 중인 작업이 있으면 5초마다 자동 새로고침
  useEffect(() => {
    if (!hasActiveRun) return
    const interval = setInterval(fetchRuns, 5000)
    return () => clearInterval(interval)
  }, [hasActiveRun, fetchRuns])

  async function handleManualTrigger() {
    if (!collectAds && !collectInventory) {
      toast.error('최소 한 가지 작업을 선택해주세요')
      return
    }
    setIsTriggering(true)
    setScopePopoverOpen(false)
    try {
      const res = await fetch('/api/collection/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ collectAds, collectInventory }),
      })

      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        const message = (data as { message?: string }).message ?? '수동 수집 시작에 실패했습니다'
        toast.error(message)
        return
      }

      toast.success('수동 수집이 시작되었습니다')
      await fetchRuns()
    } catch {
      toast.error('수동 수집 시작 중 오류가 발생했습니다')
    } finally {
      setIsTriggering(false)
    }
  }

  async function handleForceStop() {
    if (!activeRun) return
    setIsCancelling(true)
    try {
      const res = await fetch(`/api/collection/runs/${activeRun.id}`, {
        method: 'DELETE',
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        toast.error((data as { message?: string }).message ?? '강제 종료에 실패했습니다')
        return
      }
      toast.success('수집 작업이 강제 종료되었습니다')
      await fetchRuns()
    } catch {
      toast.error('강제 종료 중 오류가 발생했습니다')
    } finally {
      setIsCancelling(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <div>
            <CardTitle>수집 이력</CardTitle>
            <CardDescription>최근 데이터 수집 실행 기록을 확인합니다.</CardDescription>
          </div>
          <div className="flex items-center gap-2">
            {hasActiveRun ? (
              <Button
                size="sm"
                variant="destructive"
                className="max-sm:min-h-11"
                onClick={handleForceStop}
                disabled={isCancelling}
              >
                {isCancelling ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    종료 중...
                  </>
                ) : (
                  <>
                    <Square className="mr-2 h-4 w-4" />
                    강제 종료
                  </>
                )}
              </Button>
            ) : (
              <Popover open={scopePopoverOpen} onOpenChange={setScopePopoverOpen}>
                <PopoverTrigger asChild>
                  <Button size="sm" className="max-sm:min-h-11" disabled={isTriggering}>
                    {isTriggering ? (
                      <>
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        수집 시작 중...
                      </>
                    ) : (
                      <>
                        <Play className="mr-2 h-4 w-4" />
                        수동 수집
                      </>
                    )}
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-64">
                  <div className="space-y-3">
                    <div>
                      <p className="text-sm font-medium">수집할 작업 선택</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        판매 데이터는 자동 수집 전용입니다.
                      </p>
                    </div>
                    <div className="space-y-2.5">
                      <label className="flex cursor-pointer items-center gap-2 text-sm">
                        <Checkbox
                          checked={collectAds}
                          onCheckedChange={(v) => setCollectAds(v === true)}
                        />
                        광고 데이터
                      </label>
                      <label className="flex cursor-pointer items-center gap-2 text-sm">
                        <Checkbox
                          checked={collectInventory}
                          onCheckedChange={(v) => setCollectInventory(v === true)}
                        />
                        재고현황
                      </label>
                    </div>
                    <Button
                      size="sm"
                      className="w-full"
                      onClick={handleManualTrigger}
                      disabled={isTriggering || (!collectAds && !collectInventory)}
                    >
                      <Play className="mr-2 h-4 w-4" />
                      수집 시작
                    </Button>
                  </div>
                </PopoverContent>
              </Popover>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : runs.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">수집 이력이 없습니다</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="max-sm:sticky max-sm:left-0 max-sm:z-20 max-sm:bg-card">
                  날짜
                </TableHead>
                <TableHead>상태</TableHead>
                <TableHead>유형</TableHead>
                <TableHead>시작시간</TableHead>
                <TableHead>소요시간</TableHead>
                <TableHead>결과</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {runs.map((run) => (
                <TableRow key={run.id}>
                  <TableCell className="font-medium max-sm:sticky max-sm:left-0 max-sm:z-10 max-sm:bg-card">
                    {formatDate(run.createdAt)}
                  </TableCell>
                  <TableCell>
                    <Badge
                      className={cn(STATUS_CONFIG[run.status as CollectionRunStatus]?.className)}
                    >
                      {STATUS_CONFIG[run.status as CollectionRunStatus]?.label ?? run.status}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant="secondary"
                      className={cn('text-[10px]', TRIGGER_CONFIG[run.triggeredBy]?.className)}
                    >
                      {TRIGGER_CONFIG[run.triggeredBy]?.label ?? run.triggeredBy}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {run.startedAt ? formatDateTime(run.startedAt) : '-'}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {run.startedAt && run.completedAt
                      ? formatDuration(
                          new Date(run.completedAt).getTime() - new Date(run.startedAt).getTime()
                        )
                      : '-'}
                  </TableCell>
                  <TableCell>
                    <div className="max-w-[300px] max-sm:w-36 max-sm:wrap-anywhere max-sm:break-keep max-sm:whitespace-normal">
                      {run.status === 'COMPLETED' && run.error ? (
                        // 광고 수집은 성공했으나 재고 등 후속 단계 일부 실패 — 업로드 정보 + 경고 병기
                        <span className="flex flex-col gap-0.5 text-sm">
                          {run.upload && (
                            <span className="text-muted-foreground">
                              {formatDate(run.upload.periodStart)} ~{' '}
                              {formatDate(run.upload.periodEnd)}
                              {' · '}
                              <span className="font-medium text-foreground">
                                {(
                                  run.upload.insertedRows ??
                                  run.upload.totalRows ??
                                  0
                                ).toLocaleString()}
                                건
                              </span>
                            </span>
                          )}
                          <span
                            className="truncate text-amber-600 max-sm:whitespace-normal dark:text-amber-500"
                            title={run.error}
                          >
                            ⚠ {run.error}
                          </span>
                        </span>
                      ) : run.error ? (
                        <span
                          className="block truncate text-sm text-destructive max-sm:whitespace-normal"
                          title={run.error}
                        >
                          {run.error}
                        </span>
                      ) : run.upload ? (
                        <span className="text-sm text-muted-foreground">
                          {formatDate(run.upload.periodStart)} ~ {formatDate(run.upload.periodEnd)}
                          {' · '}
                          <span className="font-medium text-foreground">
                            {(
                              run.upload.insertedRows ??
                              run.upload.totalRows ??
                              0
                            ).toLocaleString()}
                            건
                          </span>
                          {(run.upload.duplicateRows ?? 0) > 0 && (
                            <span className="text-muted-foreground">
                              {' '}
                              (중복 {run.upload.duplicateRows}건)
                            </span>
                          )}
                        </span>
                      ) : run.status === 'COMPLETED' ? (
                        <span className="text-sm text-muted-foreground">완료</span>
                      ) : ACTIVE_STATUSES.includes(run.status) ? (
                        <span className="text-sm text-muted-foreground">진행 중...</span>
                      ) : (
                        <span className="text-muted-foreground">-</span>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}
