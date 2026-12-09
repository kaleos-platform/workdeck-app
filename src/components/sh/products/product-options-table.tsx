'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Info, Loader2, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { applyRangeSelection } from '@/lib/range-selection'
import { Button } from '@/components/ui/button'
import {
  FloatingActionBar,
  floatingActionButtonClass,
  floatingActionButtonDestructiveClass,
} from '@/components/ui/floating-action-bar'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import {
  dedupeOptionSkus,
  generateOptionSku,
  normalizeOptionAttributes,
  type AttrCodeSpec,
} from '@/lib/sh/option-code'
import { costExVat, SUPPLY_VAT_RATE } from '@/lib/sh/cost'
import {
  StockedOptionsWarning,
  type StockedOptionTarget,
} from '@/components/sh/products/stocked-options-warning'

type OptionRow = {
  id: string
  name: string
  sku: string | null
  costPrice: number | string | null
  costVatIncluded?: boolean
  retailPrice: number | string | null
  attributeValues: Record<string, string> | null
  totalStock: number
  /** 단종(DISCONTINUED)이면 생산·발주에서 제외된다 */
  status?: 'ACTIVE' | 'DISCONTINUED'
}

type ProductResp = {
  id: string
  code: string | null
  optionAttributes: unknown
  options: OptionRow[]
}

/** 완료(입고완료) 생산 차수 가중평균 단가 — options API가 계산해 내려줌 */
type ProductionCostInfo = {
  unitCost: number
  runCount: number
}

type Props = {
  productId: string
  onChanged?: () => void
  /** dirty 행 수를 부모로 보고 — SaveStatusChip 통합 */
  onDirtyChange?: (count: number) => void
  /** 자동 저장 진행 중 여부를 부모로 보고 */
  onSavingChange?: (saving: boolean) => void
  /** 자동 저장 실패 메시지 */
  onError?: (msg: string | null) => void
  /** 부모가 재시도를 호출할 수 있게 트리거 노출 */
  onRetryRefAvailable?: (retry: () => void) => void
}

/** 행별 draft (sku/원가/소비자가 inline 편집) */
type OptionDraft = {
  sku: string
  costPrice: string
  costVatIncluded: boolean
  retailPrice: string
}

function rowToString(v: number | string | null): string {
  return v != null ? String(v) : ''
}

export function ProductOptionsTable({
  productId,
  onChanged,
  onDirtyChange,
  onSavingChange,
  onError,
  onRetryRefAvailable,
}: Props) {
  const [product, setProduct] = useState<ProductResp | null>(null)
  const [options, setOptions] = useState<OptionRow[]>([])
  const [drafts, setDrafts] = useState<Record<string, OptionDraft>>({})
  const [loading, setLoading] = useState(true)
  const [autoSaving, setAutoSaving] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulkOpen, setBulkOpen] = useState(false)
  const [bulkSaving, setBulkSaving] = useState(false)
  const [bulkCost, setBulkCost] = useState('')
  const [bulkCostVat, setBulkCostVat] = useState(false)
  const [bulkRetail, setBulkRetail] = useState('')
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<{
    id: string
    name: string
    stock: number
    /** 재고 0 조정 후 삭제(zeroStock=1) — 화면 재고≠0 이거나 서버가 409(remaining)로 알려 준 경우 */
    zeroStock: boolean
  } | null>(null)
  const [bulkDeleteConfirmOpen, setBulkDeleteConfirmOpen] = useState(false)
  // 일괄 삭제 중 서버가 409(remaining)로 막은 옵션(합계 0·보관 장소별 상쇄 등) — 다시 확인받는다
  const [bulkRecheck, setBulkRecheck] = useState<StockedOptionTarget[]>([])
  const [productionCost, setProductionCost] = useState<ProductionCostInfo | null>(null)
  const [useProductionCost, setUseProductionCost] = useState(false)
  const [toggleSaving, setToggleSaving] = useState(false)
  const [creatingDefault, setCreatingDefault] = useState(false)
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const activeSavePromiseRef = useRef<Promise<void> | null>(null)
  const dirtyIdsRef = useRef<Set<string>>(new Set())

  // loading 은 초기값(true)만 쓴다 — 삭제·일괄 수정 뒤 재조회에서 표 전체가 깜빡이지 않게
  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/sh/products/${productId}`)
      if (!res.ok) return
      const json = await res.json()
      const prod: ProductResp = json.product ?? json
      // 옵션 기본 로드 (totalStock 별도 조회 필요 시 options API 사용)
      const optsRes = await fetch(`/api/sh/products/${productId}/options`)
      const optsJson = await optsRes.json().catch(() => ({}))
      const opts: OptionRow[] = optsJson.options ?? optsJson ?? prod.options ?? []
      setProduct(prod)
      setOptions(opts)
      setProductionCost(optsJson.productionCost ?? null)
      setUseProductionCost(optsJson.useProductionCost === true)
      const d: Record<string, OptionDraft> = {}
      opts.forEach((o) => {
        d[o.id] = {
          sku: o.sku ?? '',
          costPrice: rowToString(o.costPrice),
          costVatIncluded: o.costVatIncluded ?? false,
          retailPrice: rowToString(o.retailPrice),
        }
      })
      setDrafts(d)
      setSelected(new Set())
    } finally {
      setLoading(false)
    }
  }, [productId])

  useEffect(() => {
    void load()
  }, [load])

  // 속성 정의 (동적 컬럼 렌더)
  const attributes = useMemo(
    () => (product ? normalizeOptionAttributes(product.optionAttributes) : []),
    [product]
  )

  // sku 중복 Map — 각 sku가 몇 번 쓰이는지
  const skuCount = useMemo(() => {
    const m = new Map<string, number>()
    for (const o of options) {
      const key = (drafts[o.id]?.sku ?? o.sku ?? '').trim()
      if (!key) continue
      m.set(key, (m.get(key) ?? 0) + 1)
    }
    return m
  }, [options, drafts])

  // 원본 옵션과 draft 비교로 dirty id 계산
  const dirtyIds = useMemo(() => {
    const set = new Set<string>()
    for (const o of options) {
      const d = drafts[o.id]
      if (!d) continue
      const origSku = o.sku ?? ''
      const origCost = rowToString(o.costPrice)
      const origRetail = rowToString(o.retailPrice)
      const origCostVat = o.costVatIncluded ?? false
      if (
        d.sku !== origSku ||
        d.costPrice !== origCost ||
        d.retailPrice !== origRetail ||
        d.costVatIncluded !== origCostVat
      ) {
        set.add(o.id)
      }
    }
    return set
  }, [options, drafts])

  // dirtyIds ref 동기화 (runAutoSave 클로저 캡처 시점 문제 회피)
  dirtyIdsRef.current = dirtyIds

  // dirty/saving 보고
  useEffect(() => {
    onDirtyChange?.(dirtyIds.size)
  }, [dirtyIds, onDirtyChange])

  useEffect(() => {
    onSavingChange?.(autoSaving)
  }, [autoSaving, onSavingChange])

  function updateDraft(id: string, field: 'sku' | 'costPrice' | 'retailPrice', value: string) {
    setDrafts((prev) => ({ ...prev, [id]: { ...prev[id], [field]: value } }))
    scheduleAutoSave(400)
  }

  function toggleDraftVat(id: string, value: boolean) {
    setDrafts((prev) => ({ ...prev, [id]: { ...prev[id], costVatIncluded: value } }))
    scheduleAutoSave(400)
  }

  const runAutoSave = useCallback(async () => {
    if (autoSaving) return
    if (dirtyIds.size === 0) return
    setAutoSaving(true)
    onError?.(null)
    const promise = (async () => {
      const failures: string[] = []
      const idsToSave = Array.from(dirtyIds)
      const responses = await Promise.all(
        idsToSave.map(async (id) => {
          const d = drafts[id]
          if (!d) return null
          try {
            const res = await fetch(`/api/sh/products/${productId}/options/${id}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                sku: d.sku.trim() || null,
                costPrice: d.costPrice ? parseFloat(d.costPrice) : null,
                costVatIncluded: d.costVatIncluded,
                retailPrice: d.retailPrice ? parseFloat(d.retailPrice) : null,
              }),
            })
            const data = await res.json().catch(() => ({}))
            if (!res.ok) {
              failures.push(data?.message ?? `옵션 ${id} 저장 실패`)
              return null
            }
            const updated = (data?.option ?? data) as OptionRow
            return { id, updated, sent: d }
          } catch (err) {
            failures.push(err instanceof Error ? err.message : '저장 실패')
            return null
          }
        })
      )
      // 응답으로 받은 옵션을 options에 머지 (전체 reload 대신)
      const updates = responses.filter(
        (r): r is { id: string; updated: OptionRow; sent: OptionDraft } => !!r
      )
      if (updates.length > 0) {
        setOptions((prev) =>
          prev.map((o) => {
            const u = updates.find((x) => x.id === o.id)
            return u ? { ...o, ...u.updated } : o
          })
        )
        // drafts도 새 원본값으로 동기화 — 단, 저장 중 사용자가 그 행을 더 고쳤으면 입력을 유지
        // (dirty 로 남아 아래 재스케줄로 다시 저장된다)
        setDrafts((prev) => {
          const next = { ...prev }
          for (const u of updates) {
            const cur = prev[u.id]
            if (
              cur &&
              (cur.sku !== u.sent.sku ||
                cur.costPrice !== u.sent.costPrice ||
                cur.retailPrice !== u.sent.retailPrice ||
                cur.costVatIncluded !== u.sent.costVatIncluded)
            )
              continue
            next[u.id] = {
              sku: u.updated.sku ?? '',
              costPrice: rowToString(u.updated.costPrice),
              costVatIncluded: u.updated.costVatIncluded ?? false,
              retailPrice: rowToString(u.updated.retailPrice),
            }
          }
          return next
        })
        // onChanged 는 부르지 않는다 — 부모가 키를 올려 패널을 리마운트하면 입력 포커스가 날아간다.
        // sku·원가·소비자가는 다른 패널이 쓰지 않는다.
      }
      if (failures.length > 0) {
        onError?.(failures[0])
      }
      setAutoSaving(false)
      activeSavePromiseRef.current = null
      // 저장 중 새 편집이 발생했으면 재스케줄
      if (dirtyIdsRef.current.size > 0) scheduleAutoSave(200)
    })()
    activeSavePromiseRef.current = promise
    await promise
  }, [dirtyIds, drafts, productId, autoSaving, onError])

  const runAutoSaveRef = useRef(runAutoSave)
  runAutoSaveRef.current = runAutoSave

  function scheduleAutoSave(delay = 400) {
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current)
    autoSaveTimerRef.current = setTimeout(() => {
      autoSaveTimerRef.current = null
      void runAutoSaveRef.current()
    }, delay)
  }

  // 재시도 트리거 노출
  useEffect(() => {
    if (onRetryRefAvailable) {
      onRetryRefAvailable(() => {
        onError?.(null)
        void runAutoSaveRef.current()
      })
    }
  }, [onRetryRefAvailable, onError])

  // 언마운트 정리
  useEffect(() => {
    return () => {
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current)
    }
  }, [])

  // 페이지 이탈 방지
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (dirtyIds.size > 0 || autoSaving) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [dirtyIds, autoSaving])

  async function confirmDeleteOption() {
    if (!deleteTarget) return
    const target = deleteTarget
    setDeleteConfirmOpen(false)
    setDeleteTarget(null)
    try {
      const res = await fetch(
        `/api/sh/products/${productId}/options/${target.id}${target.zeroStock ? '?zeroStock=1' : ''}`,
        { method: 'DELETE' }
      )
      if (!res.ok) {
        const d = await res.json().catch(() => ({}))
        // 화면 재고가 오래돼 0으로 보였는데 실제로 남아 있으면 수량을 보여 주고 다시 확인받는다
        if (res.status === 409 && typeof d?.remaining === 'number') {
          setDeleteTarget({ ...target, stock: d.remaining, zeroStock: true })
          setDeleteConfirmOpen(true)
          return
        }
        throw new Error(d?.message ?? '삭제 실패')
      }
      toast.success('옵션이 삭제되었습니다')
      await load()
      onChanged?.()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '삭제 실패')
    }
  }

  const toggleAll = useCallback(
    (checked: boolean) => {
      setSelected(checked ? new Set(options.map((o) => o.id)) : new Set())
    },
    [options]
  )

  const lastClickedIndexRef = useRef<number | null>(null)
  const toggleOne = useCallback(
    (id: string, index: number, shiftKey: boolean) => {
      setSelected((prev) =>
        applyRangeSelection(
          prev,
          options.map((o) => o.id),
          id,
          index,
          shiftKey,
          lastClickedIndexRef.current
        )
      )
      lastClickedIndexRef.current = index
    },
    [options]
  )

  async function applyBulkEdit() {
    if (selected.size === 0) return
    const costVal = bulkCost.trim() !== '' ? parseFloat(bulkCost) : null
    const retailVal = bulkRetail.trim() !== '' ? parseFloat(bulkRetail) : null
    if (costVal === null && retailVal === null) {
      toast.error('공급원가 또는 소비자가 중 하나 이상 입력하세요')
      return
    }
    setBulkSaving(true)
    try {
      await Promise.all(
        Array.from(selected).map(async (id) => {
          const body: Record<string, number | boolean> = {}
          if (costVal !== null) {
            body.costPrice = costVal
            body.costVatIncluded = bulkCostVat
          }
          if (retailVal !== null) body.retailPrice = retailVal
          const res = await fetch(`/api/sh/products/${productId}/options/${id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          })
          if (!res.ok) {
            const d = await res.json().catch(() => ({}))
            throw new Error(d?.message ?? '일괄 편집 실패')
          }
        })
      )
      toast.success(`${selected.size}개 옵션이 업데이트되었습니다`)
      setBulkOpen(false)
      setBulkCost('')
      setBulkCostVat(false)
      setBulkRetail('')
      await load()
      onChanged?.()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '일괄 편집 실패')
    } finally {
      setBulkSaving(false)
    }
  }

  async function regenerateSku() {
    if (selected.size === 0 || !product) return
    const productCode = product.code?.trim() || null
    // Set 순회 순서가 아니라 테이블 표시 순서로 배정해야 접미사가 결정적이다
    const targets = options.filter((o) => selected.has(o.id))
    const desired = targets.map((o) => {
      const attrValues = o.attributeValues ?? {}
      const specs: AttrCodeSpec[] = attributes.map((attr, attrIdx) => {
        const val = attrValues[attr.name] ?? ''
        const match = attr.values.find((v) => v.value === val)
        const code = match?.code?.trim() ?? ''
        const maxLen = Math.max(0, ...attr.values.map((v) => v.code?.length ?? 0))
        return { attrIdx, code, maxLen }
      })
      return generateOptionSku({ productCode, attributeCodes: specs })
    })
    // 재생성 대상이 아닌 옵션의 기존 SKU와도 겹치면 안 된다
    const reserved = options.filter((o) => !selected.has(o.id)).map((o) => o.sku ?? '')
    const finalSkus = dedupeOptionSkus(desired, reserved)
    setBulkSaving(true)
    try {
      await Promise.all(
        targets.map(async (o, idx) => {
          const newSku = finalSkus[idx]
          const res = await fetch(`/api/sh/products/${productId}/options/${o.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sku: newSku || null }),
          })
          if (!res.ok) {
            const d = await res.json().catch(() => ({}))
            throw new Error(d?.message ?? 'SKU 재생성 실패')
          }
        })
      )
      toast.success(`${selected.size}개 옵션의 관리코드가 재생성되었습니다`)
      await load()
      onChanged?.()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'SKU 재생성 실패')
    } finally {
      setBulkSaving(false)
    }
  }

  /**
   * 옵션 0건 복구 — 속성 없이 '기본' 옵션 1건을 만든다.
   * 상품 생성 API가 옵션 미전송 시 자동 생성하는 것과 같은 이름 규칙을 따른다.
   */
  async function createDefaultOption() {
    setCreatingDefault(true)
    try {
      const res = await fetch(`/api/sh/products/${productId}/options`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '기본', attributeValues: {} }),
      })
      if (!res.ok) {
        const d = await res.json().catch(() => ({}))
        throw new Error(d?.message ?? '기본 옵션 생성 실패')
      }
      await load()
      onChanged?.()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '기본 옵션 생성 실패')
    } finally {
      setCreatingDefault(false)
    }
  }

  async function setOptionStatus(ids: string[], status: 'ACTIVE' | 'DISCONTINUED') {
    if (ids.length === 0) return
    setBulkSaving(true)
    try {
      const res = await fetch('/api/sh/inventory/option-status', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ optionIds: ids, status }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.message ?? '상태 변경 실패')
      toast.success(
        status === 'DISCONTINUED'
          ? `${data.updated}개 옵션 단종 — 생산·발주에서 제외됩니다`
          : `${data.updated}개 옵션 판매중으로 변경`
      )
      await load()
      onChanged?.()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '상태 변경 실패')
    } finally {
      setBulkSaving(false)
    }
  }

  async function bulkDelete() {
    if (selected.size === 0) return
    setBulkDeleteConfirmOpen(false)
    setBulkSaving(true)
    try {
      const results = await Promise.all(
        options
          .filter((o) => selected.has(o.id))
          .map(async ({ id, name, totalStock }) => {
            // 확인 팝업에서 수량을 보여 준 옵션만 0으로 조정하고 삭제한다
            const res = await fetch(
              `/api/sh/products/${productId}/options/${id}${totalStock !== 0 ? '?zeroStock=1' : ''}`,
              { method: 'DELETE' }
            )
            if (!res.ok) {
              const d = await res.json().catch(() => ({}))
              if (res.status === 409 && typeof d?.remaining === 'number') {
                return { id, name, error: null, recheck: d.remaining as number }
              }
              return { id, name, error: (d?.message as string) ?? '삭제 실패', recheck: null }
            }
            return { id, name, error: null, recheck: null }
          })
      )
      const failed = results.filter((r) => r.error)
      const succeeded = results.filter((r) => !r.error && r.recheck === null)
      if (succeeded.length > 0) toast.success(`${succeeded.length}개 옵션 삭제됨`)
      if (failed.length > 0) toast.error(failed[0].error ?? '일부 옵션 삭제 실패')
      const recheck = results.flatMap((r) =>
        r.recheck === null ? [] : [{ id: r.id, name: r.name, totalStock: r.recheck }]
      )
      setBulkRecheck(recheck)
      await load()
      onChanged?.()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '삭제 실패')
    } finally {
      setBulkSaving(false)
    }
  }

  // 일괄 삭제 재확인 — 확인하면 재고를 0으로 조정하고 삭제한다(zeroStock=1 은 409 없이 끝난다)
  async function bulkRecheckDelete() {
    const targets = bulkRecheck
    setBulkRecheck([])
    if (targets.length === 0) return
    setBulkSaving(true)
    try {
      const failed: string[] = []
      for (const t of targets) {
        const res = await fetch(`/api/sh/products/${productId}/options/${t.id}?zeroStock=1`, {
          method: 'DELETE',
        }).catch(() => null)
        if (!res?.ok) failed.push(t.name)
      }
      const done = targets.length - failed.length
      if (done > 0) toast.success(`재고를 0으로 조정하고 ${done}개 옵션을 삭제했습니다`)
      if (failed.length > 0) toast.error(`옵션 ${failed.length}개 삭제 실패: ${failed.join(', ')}`)
      await load()
      onChanged?.()
    } finally {
      setBulkSaving(false)
    }
  }

  async function toggleUseProductionCost(next: boolean) {
    // 편집 직후 예약된 디바운스 자동저장이 토글 후 발화하지 않도록 먼저 flush
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current)
      autoSaveTimerRef.current = null
      await runAutoSaveRef.current()
    }
    setToggleSaving(true)
    try {
      const res = await fetch(`/api/sh/products/${productId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ useProductionCost: next }),
      })
      if (!res.ok) {
        const d = await res.json().catch(() => ({}))
        throw new Error(d?.message ?? '생산차수 원가 연동 설정 저장 실패')
      }
      setUseProductionCost(next)
      onChanged?.()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '생산차수 원가 연동 설정 저장 실패')
    } finally {
      setToggleSaving(false)
    }
  }

  if (loading) {
    return <p className="text-sm text-muted-foreground">불러오는 중...</p>
  }

  // 생산차수 원가 연동 ON + 완료 차수 존재 → 공급원가 입력 잠금(파생 표시)
  const costLocked = useProductionCost && productionCost != null
  const derivedCostStr = costLocked ? String(Math.round(productionCost.unitCost)) : null

  const allChecked = options.length > 0 && selected.size === options.length
  const bulkStocked = options.filter((o) => selected.has(o.id) && o.totalStock !== 0)
  const attrNames = attributes.map((a) => a.name)
  const colSpan = 1 + attrNames.length + 7 // 체크박스 + 속성 + sku/공급원가/소비자가/마진율/재고/상태/액션

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">옵션 ({options.length})</h3>
        <div className="flex items-center gap-2">
          <Switch
            id="use-production-cost"
            checked={useProductionCost}
            disabled={toggleSaving || (!useProductionCost && productionCost == null)}
            onCheckedChange={(v) => void toggleUseProductionCost(v === true)}
          />
          <Label
            htmlFor="use-production-cost"
            className={`text-xs ${productionCost == null ? 'text-muted-foreground' : ''}`}
          >
            생산차수 원가 연동
          </Label>
          <span className="text-xs text-muted-foreground">
            {productionCost != null
              ? `완료 ${productionCost.runCount}개 차수 가중평균 ${Math.round(
                  productionCost.unitCost
                ).toLocaleString('ko-KR')}원`
              : '완료(입고완료)된 생산 차수가 없습니다'}
          </span>
        </div>
      </div>

      <FloatingActionBar
        open={selected.size > 0}
        onClear={() => setSelected(new Set())}
        clearDisabled={bulkSaving}
        actions={
          <>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className={floatingActionButtonClass}
              onClick={() => setBulkOpen(true)}
              disabled={bulkSaving}
            >
              일괄 편집
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className={floatingActionButtonClass}
              onClick={regenerateSku}
              disabled={bulkSaving}
              title="현재 속성 코드 규칙({상품코드}-{속성코드들})으로 관리코드를 다시 만들어 덮어씁니다"
            >
              <RefreshCw className="mr-1 h-3.5 w-3.5" />
              관리코드(SKU) 재반영
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className={floatingActionButtonClass}
              onClick={() => setOptionStatus(Array.from(selected), 'DISCONTINUED')}
              disabled={bulkSaving}
              title="생산·발주 대상에서 제외합니다. 남은 재고는 계속 판매·출고됩니다"
            >
              단종 처리
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className={floatingActionButtonClass}
              onClick={() => setOptionStatus(Array.from(selected), 'ACTIVE')}
              disabled={bulkSaving}
            >
              판매중으로
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className={floatingActionButtonDestructiveClass}
              onClick={() => setBulkDeleteConfirmOpen(true)}
              disabled={bulkSaving}
            >
              <Trash2 className="mr-1 h-3.5 w-3.5" />
              삭제
            </Button>
          </>
        }
      >
        <span className="text-sm font-semibold">{selected.size}개 선택</span>
      </FloatingActionBar>

      <div className="overflow-x-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">
                <Checkbox
                  checked={allChecked}
                  onCheckedChange={(v) => toggleAll(v === true)}
                  aria-label="전체 선택"
                />
              </TableHead>
              {attrNames.map((n) => (
                <TableHead key={n} className="min-w-[80px]">
                  {n}
                </TableHead>
              ))}
              {attrNames.length === 0 && <TableHead className="min-w-[120px]">옵션명</TableHead>}
              <TableHead className="min-w-[140px]">관리코드 (SKU)</TableHead>
              <TableHead className="min-w-[180px]">
                <span className="inline-flex items-center gap-1">
                  공급원가
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span className="cursor-help text-muted-foreground">
                          <Info className="h-3.5 w-3.5" />
                        </span>
                      </TooltipTrigger>
                      <TooltipContent>
                        상품 생산에 발생된 금액 합계. VAT 제외 금액으로 관리됩니다 — &lsquo;VAT
                        포함&rsquo; 체크 시 입력값÷1.1이 적용됩니다.
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                </span>
              </TableHead>
              <TableHead className="min-w-[90px]">소비자가</TableHead>
              <TableHead className="min-w-[80px] text-right">마진율</TableHead>
              <TableHead className="w-16 text-right">재고</TableHead>
              <TableHead className="w-20">상태</TableHead>
              <TableHead className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {options.length === 0 ? (
              <TableRow>
                <TableCell colSpan={colSpan} className="py-8">
                  <div className="flex flex-col items-center gap-3">
                    <p className="text-center text-sm text-muted-foreground">
                      {attrNames.length > 0
                        ? '등록된 옵션이 없습니다. 위 옵션 속성에서 조합을 적용하면 옵션이 생성됩니다.'
                        : '등록된 옵션이 없습니다.'}
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant={attrNames.length > 0 ? 'outline' : 'default'}
                      onClick={() => void createDefaultOption()}
                      disabled={creatingDefault}
                    >
                      {creatingDefault ? (
                        <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                      ) : (
                        <Plus className="mr-1 h-4 w-4" />
                      )}
                      기본 옵션 추가
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ) : (
              options.map((opt, idx) => {
                const draft = drafts[opt.id] ?? {
                  sku: opt.sku ?? '',
                  costPrice: rowToString(opt.costPrice),
                  costVatIncluded: opt.costVatIncluded ?? false,
                  retailPrice: rowToString(opt.retailPrice),
                }
                const isDirty = dirtyIds.has(opt.id)
                const skuKey = draft.sku.trim()
                const isDuplicate = skuKey && (skuCount.get(skuKey) ?? 0) > 1
                // 잠금 시 파생 단가(이미 ex-VAT), 아니면 수동 draft — 표시·마진율 공통 소스
                const displayCost = costLocked ? (derivedCostStr ?? '') : draft.costPrice
                // VAT 포함 입력 시 ex-VAT 힌트 (잠금 상태는 파생값이 이미 ex-VAT)
                const exVatHint =
                  !costLocked && draft.costVatIncluded && draft.costPrice
                    ? Math.round(costExVat(parseFloat(draft.costPrice), true))
                    : null
                // 공급원가 hover 툴팁: VAT 포함가.
                // 체크(입력=VAT포함가)→입력값 그대로, 미체크(입력=ex-VAT)→입력×(1+율).
                const rawCost = parseFloat(draft.costPrice)
                const vatInclTip =
                  !costLocked && draft.costPrice && isFinite(rawCost)
                    ? draft.costVatIncluded
                      ? `(VAT포함 원가 ${Math.round(rawCost).toLocaleString('ko-KR')}원)`
                      : `(VAT포함가 ${Math.round(rawCost * (1 + SUPPLY_VAT_RATE)).toLocaleString('ko-KR')}원)`
                    : null
                return (
                  <TableRow
                    key={opt.id}
                    data-selected={selected.has(opt.id) || undefined}
                    className={`data-[selected=true]:bg-muted/50 ${
                      isDirty ? 'bg-amber-500/5' : ''
                    }`}
                  >
                    <TableCell>
                      <Checkbox
                        checked={selected.has(opt.id)}
                        onClick={(e: React.MouseEvent) => toggleOne(opt.id, idx, e.shiftKey)}
                        onCheckedChange={() => {}}
                        aria-label={`${opt.name} 선택`}
                      />
                    </TableCell>
                    {attrNames.length > 0 ? (
                      attrNames.map((n) => (
                        <TableCell key={n} className="py-2 text-sm">
                          {(opt.attributeValues ?? {})[n] ?? '-'}
                        </TableCell>
                      ))
                    ) : (
                      <TableCell className="py-2 text-sm font-medium">{opt.name}</TableCell>
                    )}
                    <TableCell>
                      <div className="flex items-center gap-1.5">
                        <Input
                          value={draft.sku}
                          placeholder="(자동)"
                          onChange={(e) => updateDraft(opt.id, 'sku', e.target.value)}
                          className="h-8"
                        />
                        {isDuplicate && (
                          <Badge
                            variant="outline"
                            className="gap-1 border-amber-500/50 bg-amber-50 text-[10px] text-amber-700 dark:bg-amber-950/30"
                            title="다른 옵션과 관리코드가 중복됩니다"
                          >
                            <AlertTriangle className="h-3 w-3" />
                            중복
                          </Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Input
                          type="number"
                          min="0"
                          value={displayCost}
                          onChange={(e) => updateDraft(opt.id, 'costPrice', e.target.value)}
                          disabled={costLocked}
                          title={
                            costLocked
                              ? '생산차수 원가 연동 중 — 완료 차수 가중평균 단가(VAT 제외)가 적용됩니다'
                              : (vatInclTip ?? undefined)
                          }
                          placeholder="0"
                          className="h-8 min-w-0 flex-1"
                        />
                        {!costLocked && (
                          <label className="flex shrink-0 flex-col text-[10px] leading-tight text-muted-foreground">
                            <span className="flex items-center gap-1">
                              <Checkbox
                                checked={draft.costVatIncluded}
                                onCheckedChange={(v) => toggleDraftVat(opt.id, v === true)}
                                aria-label="공급원가 VAT 포함"
                                className="h-3.5 w-3.5"
                              />
                              VAT 포함
                            </span>
                            {exVatHint != null && (
                              <span className="tabular-nums">
                                제외 ₩{exVatHint.toLocaleString('ko-KR')}
                              </span>
                            )}
                          </label>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Input
                        type="number"
                        min="0"
                        value={draft.retailPrice}
                        onChange={(e) => updateDraft(opt.id, 'retailPrice', e.target.value)}
                        placeholder="0"
                        className="h-8"
                      />
                    </TableCell>
                    <TableCell className="text-right text-muted-foreground tabular-nums">
                      {marginPercent(displayCost, draft.retailPrice)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {(opt.totalStock ?? 0).toLocaleString('ko-KR')}
                    </TableCell>
                    <TableCell>
                      <button
                        type="button"
                        disabled={bulkSaving}
                        onClick={() =>
                          setOptionStatus(
                            [opt.id],
                            opt.status === 'DISCONTINUED' ? 'ACTIVE' : 'DISCONTINUED'
                          )
                        }
                        title={
                          opt.status === 'DISCONTINUED'
                            ? '클릭하면 판매중으로 바꿉니다'
                            : '클릭하면 단종 처리합니다 — 생산·발주에서 제외'
                        }
                      >
                        {opt.status === 'DISCONTINUED' ? (
                          <Badge variant="outline" className="border-zinc-300 text-zinc-500">
                            단종
                          </Badge>
                        ) : (
                          <Badge
                            variant="outline"
                            className="border-emerald-200 bg-emerald-50 text-emerald-700"
                          >
                            판매중
                          </Badge>
                        )}
                      </button>
                    </TableCell>
                    <TableCell>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        onClick={() => {
                          setDeleteTarget({
                            id: opt.id,
                            name: opt.name,
                            stock: opt.totalStock,
                            zeroStock: opt.totalStock !== 0,
                          })
                          setDeleteConfirmOpen(true)
                        }}
                        aria-label={`${opt.name} 삭제`}
                      >
                        <X className="h-3 w-3" />
                      </Button>
                    </TableCell>
                  </TableRow>
                )
              })
            )}
          </TableBody>
        </Table>
      </div>

      {/* 개별 삭제 확인 */}
      <Dialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-destructive" />
              옵션 삭제
            </DialogTitle>
            <DialogDescription>
              <span className="font-medium">{deleteTarget?.name}</span> 옵션을 삭제하시겠습니까?
              {deleteTarget?.zeroStock ? (
                <span className="mt-2 block font-medium text-destructive">
                  {deleteTarget.stock === 0
                    ? '보관 장소별 재고(합계 0)를 0으로 조정하고 삭제합니다.'
                    : `재고 ${deleteTarget.stock.toLocaleString('ko-KR')}개를 0으로 조정하고 삭제합니다.`}{' '}
                  (재고 조정 기록이 남습니다)
                </span>
              ) : (
                ' 연결된 재고 기록도 함께 삭제됩니다.'
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteConfirmOpen(false)}>
              취소
            </Button>
            <Button variant="destructive" onClick={confirmDeleteOption}>
              삭제
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 일괄 삭제 확인 */}
      <Dialog open={bulkDeleteConfirmOpen} onOpenChange={setBulkDeleteConfirmOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-destructive" />
              {selected.size}개 옵션 삭제
            </DialogTitle>
            <DialogDescription>
              선택한 {selected.size}개 옵션을 삭제하시겠습니까? 연결된 재고 기록도 함께 삭제됩니다.
            </DialogDescription>
          </DialogHeader>
          <StockedOptionsWarning options={bulkStocked} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setBulkDeleteConfirmOpen(false)}>
              취소
            </Button>
            <Button variant="destructive" onClick={bulkDelete} disabled={bulkSaving}>
              {bulkSaving && <Loader2 className="mr-2 h-3 w-3 animate-spin" />}
              삭제
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 일괄 삭제 재확인 — 서버가 재고 남음(409)으로 막은 옵션 */}
      <Dialog
        open={bulkRecheck.length > 0}
        onOpenChange={(open) => {
          if (!open) setBulkRecheck([])
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-destructive" />
              재고가 남은 옵션 {bulkRecheck.length}개
            </DialogTitle>
            <DialogDescription>
              보관 장소에 재고가 남아 삭제하지 않은 옵션입니다. 재고를 0으로 조정하고 삭제할까요?
            </DialogDescription>
          </DialogHeader>
          <StockedOptionsWarning options={bulkRecheck} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setBulkRecheck([])}>
              취소
            </Button>
            <Button variant="destructive" onClick={bulkRecheckDelete} disabled={bulkSaving}>
              삭제
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={bulkOpen} onOpenChange={setBulkOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{selected.size}개 옵션 일괄 편집</DialogTitle>
            <DialogDescription>
              비워두는 필드는 변경되지 않습니다. 속성 값은 속성 편집 섹션에서만 변경할 수 있습니다.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="bulk-cost">공급원가</Label>
              <Input
                id="bulk-cost"
                type="number"
                min="0"
                value={bulkCost}
                onChange={(e) => setBulkCost(e.target.value)}
                disabled={costLocked}
                placeholder={
                  costLocked ? '생산차수 원가 연동 중 — 편집 불가' : '변경 없으면 비워두세요'
                }
              />
              {!costLocked && (
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Checkbox
                    checked={bulkCostVat}
                    onCheckedChange={(v) => setBulkCostVat(v === true)}
                    aria-label="공급원가 VAT 포함"
                    className="h-3.5 w-3.5"
                  />
                  VAT 포함 (체크 시 입력값÷1.1로 VAT 제외 관리)
                </label>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bulk-retail">소비자가</Label>
              <Input
                id="bulk-retail"
                type="number"
                min="0"
                value={bulkRetail}
                onChange={(e) => setBulkRetail(e.target.value)}
                placeholder="변경 없으면 비워두세요"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBulkOpen(false)} disabled={bulkSaving}>
              취소
            </Button>
            <Button onClick={applyBulkEdit} disabled={bulkSaving}>
              {bulkSaving && <Loader2 className="mr-2 h-3 w-3 animate-spin" />}
              적용
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function marginPercent(cost: string, retail: string): string {
  const c = parseFloat(cost)
  const r = parseFloat(retail)
  if (!isFinite(c) || !isFinite(r) || r <= 0) return '-'
  return `${(((r - c) / r) * 100).toFixed(1)}%`
}
