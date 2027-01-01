'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { FloatingActionBar, floatingActionButtonClass } from '@/components/ui/floating-action-bar'
import { ExpiryCountdown } from './expiry-countdown'
import { ApprovalDetailSheet } from './approval-detail-sheet'
import { BulkDecisionDialog } from './bulk-decision-dialog'
import {
  BULK_LIMIT,
  DECK_LABELS,
  SOURCE_LABELS,
  STATUS_LABELS,
  type AgentPendingActionDTO,
  type AgentActionStatusValue,
} from './types'

type TabKey = 'pending' | 'processed'

const PROCESSED_STATUSES: AgentActionStatusValue[] = [
  'APPROVED',
  'REJECTED',
  'EXECUTED',
  'FAILED',
  'EXPIRED',
]

const DECK_FILTER_OPTIONS = [
  { value: 'all', label: '전체' },
  { value: 'finance', label: '재무 관리' },
  { value: 'seller-hub', label: '브랜드 운영' },
  { value: 'coupang-ads', label: '쿠팡 광고 관리' },
]

const SOURCE_FILTER_OPTIONS = [
  { value: 'all', label: '전체 채널' },
  { value: 'MCP', label: 'MCP' },
  { value: 'WORKDECK_AGENT', label: '워크덱 에이전트' },
  { value: 'WEB', label: '웹' },
  { value: 'SYSTEM', label: '시스템' },
]

function statusBadgeVariant(status: AgentActionStatusValue) {
  if (status === 'PENDING') return 'secondary' as const
  if (status === 'EXECUTED' || status === 'APPROVED') return 'default' as const
  if (status === 'FAILED') return 'destructive' as const
  return 'outline' as const
}

export function ApprovalList({ initialActionId }: { initialActionId?: string }) {
  const linkedId = useRef(initialActionId)
  const [linkMissing, setLinkMissing] = useState(false)
  const [tab, setTab] = useState<TabKey>('pending')
  const [deckFilter, setDeckFilter] = useState('all')
  const [sourceFilter, setSourceFilter] = useState('all')
  const [actions, setActions] = useState<AgentPendingActionDTO[]>([])
  const [isLoading, setIsLoading] = useState(true)
  // 조회 실패(배포 중·네트워크 오류)를 "대기 없음"과 구분한다 — 빈 목록으로 보이면 승인을 놓친다.
  const [loadFailed, setLoadFailed] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [canDecide, setCanDecide] = useState(false)
  const [viewerRole, setViewerRole] = useState<string | null>(null)
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set())
  const [bulkDecision, setBulkDecision] = useState<'approve' | 'reject' | null>(null)
  const [bulkRunning, setBulkRunning] = useState(false)

  const fetchActions = useCallback(async () => {
    setIsLoading(true)
    setLoadFailed(false)
    try {
      const params = new URLSearchParams()
      if (deckFilter !== 'all') params.set('deck', deckFilter)
      // 처리됨 탭은 여러 상태를 포함하므로 status 필터는 서버에 단일값만 보내고
      // (PENDING만 서버 필터, 나머지는 클라이언트에서 걸러낸다)
      if (tab === 'pending') params.set('status', 'PENDING')

      const res = await fetch(`/api/agent/actions?${params.toString()}`)
      if (!res.ok) {
        setActions([])
        setCanDecide(false)
        setLoadFailed(true)
        return
      }
      const data: { actions: AgentPendingActionDTO[]; role?: string } = await res.json()
      setActions(data.actions ?? [])
      // 현재 Space에서 받은 대기 목록 안에서만 링크를 한 번 해석한다.
      if (linkedId.current) {
        const id = linkedId.current
        linkedId.current = undefined
        const url = new URL(window.location.href)
        url.searchParams.delete('actionId')
        window.history.replaceState(window.history.state, '', url)
        if (data.actions?.some((a) => a.id === id && a.status === 'PENDING')) {
          setSelectedId(id)
          setSheetOpen(true)
        } else {
          setLinkMissing(true)
        }
      }
      // 선택한 Space에서의 역할 — "기본 requiredRole=ADMIN" 가정이며,
      // 액션별로 더 엄격한(OWNER) 경우는 시트가 requiredRole로 승인 버튼을 막고, PATCH 403이 최종 안전망이다.
      setCanDecide(data.role === 'ADMIN' || data.role === 'OWNER')
      setViewerRole(data.role ?? null)
    } catch {
      setActions([])
      setLoadFailed(true)
    } finally {
      setIsLoading(false)
    }
  }, [deckFilter, tab])

  useEffect(() => {
    fetchActions()
  }, [fetchActions])

  const filtered = useMemo(() => {
    let rows = actions
    if (tab === 'processed') {
      rows = rows.filter((a) => PROCESSED_STATUSES.includes(a.status))
    }
    if (sourceFilter !== 'all') {
      rows = rows.filter((a) => a.source === sourceFilter)
    }
    return rows
  }, [actions, tab, sourceFilter])

  // 일괄 선택 대상 — 결정 권한이 있을 때 보이는 PENDING 행. OWNER 필요 항목도 선택은 되고(거절 가능),
  // 승인 시에는 서버가 항목별로 forbidden 처리한다.
  const selectable = useMemo(
    () => (canDecide ? filtered.filter((a) => a.status === 'PENDING') : []),
    [canDecide, filtered]
  )
  // 필터·탭이 바뀌어 보이지 않게 된 행은 선택에서 자연히 빠진다.
  const checked = useMemo(
    () => selectable.filter((a) => checkedIds.has(a.id)),
    [selectable, checkedIds]
  )
  const capped = selectable.length > BULK_LIMIT
  const allChecked =
    checked.length > 0 && checked.length === Math.min(selectable.length, BULK_LIMIT)

  function toggleOne(id: string, on: boolean) {
    if (on && checked.length >= BULK_LIMIT) return
    setCheckedIds((prev) => {
      const next = new Set(prev)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  }

  function toggleAll(on: boolean) {
    setCheckedIds(new Set(on ? selectable.slice(0, BULK_LIMIT).map((a) => a.id) : []))
  }

  const selectedAction = useMemo(
    () => actions.find((a) => a.id === selectedId) ?? null,
    [actions, selectedId]
  )

  function openDetail(id: string) {
    setSelectedId(id)
    setSheetOpen(true)
  }

  function handleDecided() {
    fetchActions()
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={tab} onValueChange={(v) => setTab(v as TabKey)}>
          <TabsList>
            <TabsTrigger value="pending">대기중</TabsTrigger>
            <TabsTrigger value="processed">처리됨</TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="flex flex-wrap gap-2">
          <Select value={deckFilter} onValueChange={setDeckFilter}>
            <SelectTrigger className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DECK_FILTER_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={sourceFilter} onValueChange={setSourceFilter}>
            <SelectTrigger className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SOURCE_FILTER_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {linkMissing && (
        <p role="status" className="text-sm text-muted-foreground">
          현재 대기 목록에서 요청을 찾을 수 없습니다
        </p>
      )}
      {isLoading ? (
        <div className="rounded-md border border-dashed p-10 text-center text-sm text-muted-foreground">
          불러오는 중...
        </div>
      ) : loadFailed ? (
        <div className="flex flex-col items-center gap-3 rounded-md border border-dashed p-10 text-center text-sm text-muted-foreground">
          <p role="alert">목록을 불러오지 못했습니다. 잠시 후 다시 시도하세요.</p>
          <Button size="sm" variant="outline" onClick={() => fetchActions()}>
            다시 시도
          </Button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-md border border-dashed p-10 text-center text-sm text-muted-foreground">
          {tab === 'pending' ? '승인 대기 중인 액션이 없습니다' : '처리된 액션이 없습니다'}
        </div>
      ) : (
        <div className="grid gap-3">
          {selectable.length > 0 && (
            <div className="flex items-center gap-2 px-1 text-sm">
              <Checkbox
                id="approvals-select-all"
                checked={allChecked}
                disabled={bulkRunning}
                onCheckedChange={(v) => toggleAll(v === true)}
              />
              <label htmlFor="approvals-select-all" className="cursor-pointer">
                전체 선택
              </label>
              {capped && (
                <span className="text-xs text-muted-foreground">
                  한 번에 최대 {BULK_LIMIT}건까지 선택됩니다
                </span>
              )}
            </div>
          )}
          {filtered.map((action) => (
            <Card
              key={action.id}
              className="cursor-pointer transition hover:border-primary/50 hover:shadow-sm"
              onClick={() => openDetail(action.id)}
            >
              <CardContent className="flex flex-col gap-2 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  {selectable.includes(action) && (
                    // 체크박스 클릭이 카드의 상세 열기로 번지지 않게 막는다.
                    <span onClick={(e) => e.stopPropagation()} className="flex">
                      <Checkbox
                        aria-label={`${action.summary} 선택`}
                        checked={checkedIds.has(action.id)}
                        disabled={
                          bulkRunning ||
                          (!checkedIds.has(action.id) && checked.length >= BULK_LIMIT)
                        }
                        onCheckedChange={(v) => toggleOne(action.id, v === true)}
                      />
                    </span>
                  )}
                  <Badge variant="outline">{DECK_LABELS[action.deckKey] ?? action.deckKey}</Badge>
                  <Badge variant="secondary">{action.actionType}</Badge>
                  <Badge variant={statusBadgeVariant(action.status)}>
                    {STATUS_LABELS[action.status]}
                  </Badge>
                  {action.status === 'PENDING' && (
                    <ExpiryCountdown expiresAt={action.expiresAt} className="ml-auto" />
                  )}
                </div>
                <p className="text-sm font-medium text-foreground">{action.summary}</p>
                <p className="text-xs text-muted-foreground">
                  {action.actorLabel} · {SOURCE_LABELS[action.source]}
                </p>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <FloatingActionBar
        open={checked.length > 0}
        onClear={() => setCheckedIds(new Set())}
        clearDisabled={bulkRunning}
        actions={
          <>
            <Button
              size="sm"
              variant="ghost"
              className={floatingActionButtonClass}
              disabled={bulkRunning}
              onClick={() => setBulkDecision('approve')}
            >
              승인
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className={floatingActionButtonClass}
              disabled={bulkRunning}
              onClick={() => setBulkDecision('reject')}
            >
              거절
            </Button>
          </>
        }
      >
        <span className="text-sm font-medium">{checked.length}건 선택됨</span>
      </FloatingActionBar>

      <BulkDecisionDialog
        decision={bulkDecision}
        actions={checked}
        onOpenChange={(o) => !o && setBulkDecision(null)}
        onRunningChange={setBulkRunning}
        onDone={() => {
          setCheckedIds(new Set())
          fetchActions()
        }}
      />

      <ApprovalDetailSheet
        action={selectedAction}
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        canDecide={canDecide}
        viewerRole={viewerRole}
        onDecided={handleDecided}
      />
    </div>
  )
}
