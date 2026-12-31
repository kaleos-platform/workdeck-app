'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  Layers,
  Minus,
  Pencil,
  Plus,
  ScanBarcode,
  Search,
  X,
} from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { productDisplayName } from '@/lib/sh/product-display'
import { cn } from '@/lib/utils'

type ProductRow = {
  id: string
  name: string
  internalName?: string | null
  code: string | null
  brand?: { id: string; name: string } | null
  options: { id: string; name: string; sku: string | null }[]
}

type OptionEntry = {
  optionId: string
  optionName: string
  productId: string
  productName: string
  sku: string | null
  brandName: string | null
}

type ListingEntry = {
  listingId: string
  searchName: string
  displayName: string
  itemCount: number
  channelName: string | null
  retailPrice: number | null
  composition: string // e.g. "블랙 L ×2 · 화이트 L ×1"
}

type ChannelProductGroup = {
  channelProductId: string
  productName: string // baseManagementName 우선, 없으면 productName
  listingCount: number
  listings: ListingEntry[]
}

export type MatchResult =
  | {
      mode: 'listing'
      listingId: string
      searchName: string
      displayName: string
      savedAlias: boolean
    }
  | {
      mode: 'manual'
      fulfillmentCount: number
      totalQuantity: number
      fulfillments: Array<{
        optionId: string
        productName: string
        optionName: string
        quantity: number
      }>
    }

type Tab = 'listing' | 'manual' | 'barcode'

type ManualItem = {
  optionId: string
  optionName: string
  productName: string
  quantity: number
}

type Props = {
  open: boolean
  onOpenChange: (v: boolean) => void
  orderId: string
  itemId: string
  rawName: string
  // 주문 행의 수량 — 수동 입력 탭에서 '1주문당' × orderQty 미리보기용
  orderQty?: number
  channelId?: string | null
  channelName?: string | null
  channelSet: boolean
  // 등록 화면의 모바일 배치·터치 크기만 적용한다.
  registration?: boolean
  // N배송 자동 수집 주문 — alias 저장이 유일한 영속 경로라 항상 저장
  forceAlias?: boolean
  // N배송 항목의 바코드 — 있으면 바코드별 옵션 매칭 탭을 기본으로 연다
  barcodes?: Array<{ nsBarcode: string; pickingQuantityPerOrder: number }>
  onMatched: (result: MatchResult) => void | Promise<void>
}

export function ProductMatchDialog({
  open,
  onOpenChange,
  orderId,
  itemId,
  rawName,
  orderQty = 1,
  channelId,
  channelName,
  channelSet,
  forceAlias = false,
  registration = false,
  barcodes = [],
  onMatched,
}: Props) {
  const hasBarcodes = barcodes.length > 0
  const defaultTab = hasBarcodes ? 'barcode' : channelSet ? 'listing' : 'manual'
  const [tab, setTab] = useState<Tab>(defaultTab)
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [aliasChecked, setSaveAlias] = useState(true)
  const saveAlias = forceAlias || aliasChecked
  const [submitting, setSubmitting] = useState(false)

  const bodyRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  // WebKit은 입력 커서만 노출하고 테두리를 잘라낼 수 있어 본문 안에서만 위치를 보정한다.
  const revealSearch = useCallback(() => {
    if (!registration || window.innerWidth >= 640) return
    requestAnimationFrame(() => {
      const body = bodyRef.current
      const input = searchRef.current
      if (!body || !input || document.activeElement !== input) return
      const frame = body.getBoundingClientRect()
      const box = input.getBoundingClientRect()
      if (box.top < frame.top + 4 || box.bottom > frame.bottom - 4) {
        body.scrollTop += box.top - frame.top - (frame.height - box.height) / 2
      }
    })
  }, [registration])

  useEffect(() => {
    if (!open || !registration) return
    window.addEventListener('resize', revealSearch)
    return () => window.removeEventListener('resize', revealSearch)
  }, [open, registration, revealSearch])

  // 다이얼로그 오픈 시 input을 비우면서도 debouncedSearch는 rawName으로 시드한다.
  // useEffect[search]가 첫 실행 때 search=''로 debouncedSearch를 덮어쓰지 않도록 1회 스킵.
  const skipNextDebounce = useRef(false)

  const [optionResults, setOptionResults] = useState<OptionEntry[]>([])
  const [channelProductGroups, setChannelProductGroups] = useState<ChannelProductGroup[]>([])
  const [selectedChannelProductId, setSelectedChannelProductId] = useState<string | null>(null)
  const [optionLoading, setOptionLoading] = useState(false)
  const [listingLoading, setListingLoading] = useState(false)
  const [manualItems, setManualItems] = useState<ManualItem[]>([])
  // 바코드별 매칭 — 바코드 → 선택 옵션, 옵션 검색 결과를 누르면 activeBarcode 에 지정
  const [barcodePicks, setBarcodePicks] = useState<Record<string, OptionEntry>>({})
  const [activeBarcode, setActiveBarcode] = useState<string | null>(null)

  useEffect(() => {
    if (open) {
      // input은 비워두되, 서버 조회는 원본 상품명으로 1차 시드 — 추천 결과가 즉시 노출되면서도
      // 사용자가 새 검색어를 매번 지우지 않아도 되도록 한다.
      const seed = rawName ?? ''
      setSearch('')
      setDebouncedSearch(seed)
      // debounce effect가 search=''로 debouncedSearch를 덮어쓰지 않도록 1회 skip.
      skipNextDebounce.current = true
      setTab(defaultTab)
      setManualItems([])
      setBarcodePicks({})
      setActiveBarcode(barcodes[0]?.nsBarcode ?? null)
      setSelectedChannelProductId(null)
    }
    // barcodes 는 열릴 때의 값만 쓴다(부모가 매 렌더 새 배열을 넘겨도 선택이 초기화되지 않게)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, channelSet, rawName])

  // 검색어 / 채널 변경 시 그룹 단계로 복귀
  useEffect(() => {
    setSelectedChannelProductId(null)
  }, [debouncedSearch, channelId])

  useEffect(() => {
    if (skipNextDebounce.current) {
      skipNextDebounce.current = false
      return
    }
    const t = setTimeout(() => setDebouncedSearch(search), 300)
    return () => clearTimeout(t)
  }, [search])

  // 옵션 검색 (탭 'manual' · 'barcode')
  useEffect(() => {
    if (!open || tab === 'listing') return
    const q = debouncedSearch.trim()
    setOptionLoading(true)
    const url = q
      ? `/api/sh/products?search=${encodeURIComponent(q)}&pageSize=20`
      : `/api/sh/products?pageSize=20`
    fetch(url)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const rows: ProductRow[] = data?.data ?? []
        const flattened: OptionEntry[] = []
        for (const p of rows) {
          const productName = productDisplayName(p)
          for (const o of p.options ?? []) {
            flattened.push({
              optionId: o.id,
              optionName: o.name,
              productId: p.id,
              productName,
              sku: o.sku,
              brandName: p.brand?.name ?? null,
            })
          }
        }
        setOptionResults(flattened)
      })
      .catch(() => setOptionResults([]))
      .finally(() => setOptionLoading(false))
  }, [open, tab, debouncedSearch])

  // 채널상품 + 하위 listing(items 포함) 일괄 조회 (탭 'listing') — 현재 채널에 한정
  useEffect(() => {
    if (!open || tab !== 'listing' || !channelId) return
    const q = debouncedSearch.trim()
    setListingLoading(true)
    const qs = new URLSearchParams({ channelId })
    if (q) qs.set('search', q)
    fetch(`/api/sh/products/listings/channel-products?${qs.toString()}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const groups: Array<{
          id: string
          productName: string
          baseManagementName: string | null
          listingCount: number
          listings: Array<{
            id: string
            searchName: string
            displayName: string
            retailPrice: number | null
            items?: Array<{ optionName: string; quantity: number }>
          }>
        }> = data?.groups ?? []
        setChannelProductGroups(
          groups.map((g) => ({
            channelProductId: g.id,
            productName: g.baseManagementName?.trim() || g.productName,
            listingCount: g.listingCount,
            listings: (g.listings ?? []).map((l) => {
              const items = l.items ?? []
              const composition =
                items
                  .slice(0, 3)
                  .map((it) => `${it.optionName} × ${it.quantity}`)
                  .join(' · ') + (items.length > 3 ? ' …' : '')
              return {
                listingId: l.id,
                searchName: l.searchName,
                displayName: l.displayName,
                itemCount: items.length,
                channelName: channelName ?? null,
                retailPrice: l.retailPrice,
                composition,
              }
            }),
          }))
        )
      })
      .catch(() => setChannelProductGroups([]))
      .finally(() => setListingLoading(false))
  }, [open, tab, debouncedSearch, channelId, channelName])

  const selectedGroup = useMemo(
    () => channelProductGroups.find((g) => g.channelProductId === selectedChannelProductId) ?? null,
    [channelProductGroups, selectedChannelProductId]
  )

  function addManualOption(entry: OptionEntry) {
    setManualItems((prev) => {
      const existing = prev.findIndex((m) => m.optionId === entry.optionId)
      if (existing >= 0) {
        return prev.map((m, i) => (i === existing ? { ...m, quantity: m.quantity + 1 } : m))
      }
      return [
        ...prev,
        {
          optionId: entry.optionId,
          optionName: entry.optionName,
          productName: entry.productName,
          quantity: 1,
        },
      ]
    })
  }

  function updateManualQty(optionId: string, quantity: number) {
    setManualItems((prev) =>
      prev.map((m) => (m.optionId === optionId ? { ...m, quantity: Math.max(1, quantity) } : m))
    )
  }

  function removeManualOption(optionId: string) {
    setManualItems((prev) => prev.filter((m) => m.optionId !== optionId))
  }

  async function saveManual() {
    if (manualItems.length === 0) {
      toast.error('출고 옵션을 1개 이상 추가해 주세요')
      return
    }
    setSubmitting(true)
    try {
      // 입력된 수량은 "1주문당" 수량. 서버에서 orderItem.quantity를 곱해 총 출고 수량으로 저장됨.
      const res = await fetch(`/api/sh/shipping/orders/${orderId}/items/${itemId}/match`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'manual',
          fulfillments: manualItems.map((m) => ({ optionId: m.optionId, quantity: m.quantity })),
          // 다중 fulfillment alias 저장 (ChannelProductAliasFulfillment): 채널 지정 + saveAlias 체크 시
          saveAlias: saveAlias && channelSet,
        }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.message ?? '저장 실패')
      }
      const perSetTotal = manualItems.reduce((s, m) => s + m.quantity, 0)
      const totalQuantity = perSetTotal * orderQty
      const aliasSaved = saveAlias && channelSet
      toast.success(
        `수동 입력 완료 · 출고 옵션 ${manualItems.length}종 총 ${totalQuantity}개${aliasSaved ? ' · 별칭으로 저장' : ''}`
      )
      await onMatched({
        mode: 'manual',
        fulfillmentCount: manualItems.length,
        totalQuantity,
        // UI 즉시 반영용 — 서버와 동일하게 orderQty 곱한 최종 수량으로 전달
        fulfillments: manualItems.map((m) => ({
          optionId: m.optionId,
          productName: m.productName,
          optionName: m.optionName,
          quantity: m.quantity * orderQty,
        })),
      })
      onOpenChange(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '저장 실패')
    } finally {
      setSubmitting(false)
    }
  }

  function pickBarcodeOption(entry: OptionEntry) {
    if (!activeBarcode) return
    const next = { ...barcodePicks, [activeBarcode]: entry }
    setBarcodePicks(next)
    // 다음 미지정 바코드로 이동
    setActiveBarcode(barcodes.find((b) => !next[b.nsBarcode])?.nsBarcode ?? null)
  }

  const allBarcodesPicked = hasBarcodes && barcodes.every((b) => barcodePicks[b.nsBarcode])

  async function saveBarcodes() {
    if (!allBarcodesPicked) {
      toast.error('모든 바코드에 옵션을 지정해 주세요')
      return
    }
    setSubmitting(true)
    try {
      const res = await fetch(`/api/sh/shipping/orders/${orderId}/items/${itemId}/match`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          barcodeOptions: barcodes.map((b) => ({
            nsBarcode: b.nsBarcode,
            optionId: barcodePicks[b.nsBarcode].optionId,
          })),
        }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.message ?? '저장 실패')
      }
      const fulfillments = barcodes.map((b) => {
        const o = barcodePicks[b.nsBarcode]
        return {
          optionId: o.optionId,
          productName: o.productName,
          optionName: o.optionName,
          quantity: orderQty * b.pickingQuantityPerOrder,
        }
      })
      const totalQuantity = fulfillments.reduce((s, f) => s + f.quantity, 0)
      toast.success(`바코드 ${barcodes.length}개 매칭 완료 · 총 ${totalQuantity}개 출고`)
      await onMatched({
        mode: 'manual',
        fulfillmentCount: fulfillments.length,
        totalQuantity,
        fulfillments,
      })
      onOpenChange(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '저장 실패')
    } finally {
      setSubmitting(false)
    }
  }

  function renderOptionResults(
    onPick: (e: OptionEntry) => void,
    isAdded: (e: OptionEntry) => boolean
  ) {
    if (optionLoading) {
      return <p className="py-4 text-center text-sm text-muted-foreground">검색 중...</p>
    }
    if (optionResults.length === 0) {
      return <p className="py-4 text-center text-sm text-muted-foreground">검색 결과가 없습니다</p>
    }
    return optionResults.map((e) => {
      const added = isAdded(e)
      return (
        <button
          key={e.optionId}
          type="button"
          disabled={submitting}
          onClick={() => onPick(e)}
          className={cn(
            'flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-muted disabled:opacity-50',
            registration && 'min-h-11 sm:min-h-0',
            added && 'bg-primary/5'
          )}
        >
          <div className="min-w-0">
            <p className="truncate font-medium" title={`${e.productName} — ${e.optionName}`}>
              {e.productName} <span className="text-muted-foreground">— {e.optionName}</span>
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {e.brandName ? `${e.brandName} · ` : ''}
              {e.sku ? `SKU ${e.sku}` : '관리코드 없음'}
            </p>
          </div>
          {added ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-primary" />
          ) : (
            <Plus className="h-4 w-4 shrink-0 text-muted-foreground" />
          )}
        </button>
      )
    })
  }

  async function pickListing(entry: ListingEntry) {
    setSubmitting(true)
    try {
      const res = await fetch(`/api/sh/shipping/orders/${orderId}/items/${itemId}/match`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'listing',
          listingId: entry.listingId,
          saveAlias: saveAlias && channelSet,
        }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.message ?? '매칭 실패')
      }
      const data = await res.json()
      toast.success(
        saveAlias && channelSet
          ? '판매채널 상품 매칭 완료 · 별칭으로 저장했습니다'
          : '판매채널 상품 매칭 완료'
      )
      await onMatched({
        mode: 'listing',
        listingId: entry.listingId,
        searchName: entry.searchName,
        displayName: entry.displayName,
        savedAlias: !!data?.aliasSaved,
      })
      onOpenChange(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '매칭 실패')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          'flex max-h-[90dvh] min-w-0 flex-col sm:max-w-2xl',
          // 키보드로 높이가 바뀔 때 dvh 계산이 포커스 스크롤보다 늦어지지 않도록 한다.
          registration && 'p-4 transition-none sm:p-6'
        )}
      >
        <DialogHeader className="shrink-0 pr-6">
          <DialogTitle>상품 매칭</DialogTitle>
        </DialogHeader>

        <div ref={bodyRef} className="min-h-0 min-w-0 space-y-3 overflow-y-auto">
          <DialogDescription className="[overflow-wrap:anywhere]">
            <span className="block">
              원본 상품명: <span className="font-medium text-foreground">{rawName}</span>
            </span>
            {channelName ? <span className="mt-0.5 block text-xs">채널: {channelName}</span> : null}
          </DialogDescription>
          <div className="space-y-1.5">
            <Label htmlFor="match-search">검색</Label>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="match-search"
                ref={searchRef}
                onFocus={revealSearch}
                className={cn('pl-8', registration && 'h-11 scroll-my-2 sm:h-9')}
                placeholder={
                  tab === 'listing' ? '판매채널 상품명 · 관리코드' : '관리 상품명 · SKU · 옵션'
                }
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                autoFocus
              />
            </div>
          </div>

          <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
            <TabsList
              className={cn(
                'grid w-full min-w-0',
                registration &&
                  'max-sm:min-h-[50px] [&_[data-slot=tabs-trigger]]:min-w-0 max-sm:[&_[data-slot=tabs-trigger]]:min-h-11 max-sm:[&_[data-slot=tabs-trigger]]:px-1',
                hasBarcodes ? 'grid-cols-3' : 'grid-cols-2'
              )}
            >
              {hasBarcodes && (
                <TabsTrigger value="barcode">
                  <ScanBarcode className="mr-1 h-4 w-4" />
                  바코드별
                </TabsTrigger>
              )}
              <TabsTrigger value="listing" disabled={!channelSet}>
                <Layers className="mr-1 h-4 w-4" />
                판매채널 상품
              </TabsTrigger>
              <TabsTrigger value="manual">
                <Pencil className="mr-1 h-4 w-4" />
                수동 입력
              </TabsTrigger>
            </TabsList>

            <TabsContent value="listing" className="mt-3">
              {!channelSet ? (
                <p className="py-6 text-center text-xs text-muted-foreground">
                  주문에 판매채널이 지정돼 있지 않아 판매채널 상품으로 매칭할 수 없습니다
                </p>
              ) : selectedGroup ? (
                // 2단계: 채널상품 안의 옵션 구성(listings) 목록
                <div className="space-y-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className={cn('h-7 shrink-0 px-2 text-xs', registration && 'h-11 sm:h-7')}
                      onClick={() => setSelectedChannelProductId(null)}
                      disabled={submitting}
                    >
                      <ArrowLeft className="mr-1 h-3.5 w-3.5" />
                      채널상품 목록으로
                    </Button>
                    <p
                      className="min-w-0 truncate text-xs text-muted-foreground"
                      title={selectedGroup.productName}
                    >
                      {selectedGroup.productName}
                    </p>
                  </div>
                  <div className="max-h-[45dvh] min-w-0 space-y-1 overflow-y-auto rounded-md border p-1">
                    {selectedGroup.listings.length === 0 ? (
                      <p className="py-6 text-center text-sm text-muted-foreground">
                        옵션 구성이 없습니다
                      </p>
                    ) : (
                      selectedGroup.listings.map((e) => {
                        const showSubName =
                          e.searchName && e.searchName !== selectedGroup.productName
                        return (
                          <button
                            key={e.listingId}
                            type="button"
                            disabled={submitting}
                            onClick={() => pickListing(e)}
                            className={cn(
                              'flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-muted disabled:opacity-50',
                              registration && 'min-h-11 sm:min-h-0'
                            )}
                          >
                            <div className="min-w-0">
                              <p className="truncate font-medium" title={e.composition}>
                                {e.composition || `구성 ${e.itemCount}개`}
                              </p>
                              {showSubName && (
                                <p
                                  className="truncate text-xs text-muted-foreground"
                                  title={e.searchName}
                                >
                                  {e.searchName}
                                </p>
                              )}
                            </div>
                            <CheckCircle2 className="h-4 w-4 shrink-0 text-muted-foreground" />
                          </button>
                        )
                      })
                    )}
                  </div>
                </div>
              ) : (
                // 1단계: 채널상품(ChannelProduct) 그룹 목록
                <div className="max-h-[45dvh] min-w-0 space-y-1 overflow-y-auto rounded-md border p-1">
                  {listingLoading ? (
                    <p className="py-6 text-center text-sm text-muted-foreground">검색 중...</p>
                  ) : channelProductGroups.length === 0 ? (
                    <p className="py-6 text-center text-sm text-muted-foreground">
                      이 채널에 등록된 판매채널 상품이 없습니다
                    </p>
                  ) : (
                    channelProductGroups.map((g) => (
                      <button
                        key={g.channelProductId}
                        type="button"
                        disabled={submitting}
                        onClick={() => setSelectedChannelProductId(g.channelProductId)}
                        className={cn(
                          'flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-muted disabled:opacity-50',
                          registration && 'min-h-11 sm:min-h-0'
                        )}
                      >
                        <div className="min-w-0">
                          <p className="truncate font-medium" title={g.productName}>
                            {g.productName}
                          </p>
                          <p className="truncate text-xs text-muted-foreground">
                            옵션 구성 {g.listingCount}개
                          </p>
                        </div>
                        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                      </button>
                    ))
                  )}
                </div>
              )}
            </TabsContent>

            {hasBarcodes && (
              <TabsContent value="barcode" className="mt-3 space-y-3">
                <div>
                  <p className="mb-1.5 text-xs font-medium text-muted-foreground">
                    바코드 {barcodes.length}개 — 행을 고른 뒤 아래에서 옵션을 누르세요
                  </p>
                  <ul className="space-y-1 rounded-md border p-1">
                    {barcodes.map((b) => {
                      const pick = barcodePicks[b.nsBarcode]
                      const active = activeBarcode === b.nsBarcode
                      return (
                        <li key={b.nsBarcode}>
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => setActiveBarcode(b.nsBarcode)}
                            aria-pressed={active}
                            className={cn(
                              'flex w-full items-center justify-between gap-2 rounded-sm border px-2 py-1.5 text-left text-sm hover:bg-muted disabled:opacity-50',
                              active ? 'border-primary bg-primary/5' : 'border-transparent'
                            )}
                          >
                            <div className="min-w-0">
                              <p className="truncate font-mono text-xs">{b.nsBarcode}</p>
                              <p className="truncate text-xs text-muted-foreground">
                                주문당 {b.pickingQuantityPerOrder}개 × 주문 수량 {orderQty}개 ={' '}
                                {b.pickingQuantityPerOrder * orderQty}개 출고
                              </p>
                            </div>
                            <p
                              className={cn(
                                'max-w-[55%] shrink-0 truncate text-right text-xs',
                                pick ? 'font-medium text-foreground' : 'text-muted-foreground'
                              )}
                            >
                              {pick ? `${pick.productName} — ${pick.optionName}` : '옵션 미지정'}
                            </p>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                </div>
                <div>
                  <p className="mb-1.5 text-xs font-medium text-muted-foreground">옵션 검색</p>
                  <div className="max-h-[25dvh] min-w-0 space-y-1 overflow-y-auto rounded-md border p-1">
                    {renderOptionResults(
                      pickBarcodeOption,
                      (e) => !!activeBarcode && barcodePicks[activeBarcode]?.optionId === e.optionId
                    )}
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  저장하면 바코드마다 옵션이 연결되고, 지난 N배송 주문도 다음 동기화에서 다시
                  매칭·차감됩니다
                </p>
                <Button
                  type="button"
                  onClick={saveBarcodes}
                  disabled={submitting || !allBarcodesPicked}
                  className="w-full"
                >
                  {submitting ? '저장 중...' : '바코드 매칭 저장'}
                </Button>
              </TabsContent>
            )}

            <TabsContent value="manual" className="mt-3 space-y-3">
              <div>
                <p className="mb-1.5 text-xs font-medium text-muted-foreground">옵션 검색</p>
                <div className="max-h-[25dvh] min-w-0 space-y-1 overflow-y-auto rounded-md border p-1">
                  {renderOptionResults(addManualOption, (e) =>
                    manualItems.some((m) => m.optionId === e.optionId)
                  )}
                </div>
              </div>

              <div>
                <div className="mb-1.5 flex items-start justify-between gap-2">
                  <div>
                    <p className="text-xs font-medium text-muted-foreground">출고 옵션</p>
                    <p className="text-[10px] leading-tight text-muted-foreground">
                      1 주문당 수량을 입력 — 주문 수량 {orderQty}개 × 입력값 = 총 출고
                    </p>
                  </div>
                  {manualItems.length > 0 && (
                    <p className="shrink-0 text-xs text-muted-foreground">
                      {manualItems.length}종 · 총{' '}
                      {manualItems.reduce((s, m) => s + m.quantity, 0) * orderQty}개
                    </p>
                  )}
                </div>
                {manualItems.length === 0 ? (
                  <div className="rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground">
                    위에서 옵션을 검색하고 클릭해 추가하세요
                  </div>
                ) : (
                  <ul className="space-y-1 rounded-md border p-1">
                    {manualItems.map((m) => (
                      <li
                        key={m.optionId}
                        className={cn(
                          'flex items-center gap-2 rounded-sm border border-primary/20 bg-primary/10 px-2 py-1.5',
                          registration && 'grid grid-cols-[minmax(0,1fr)_auto] sm:flex'
                        )}
                      >
                        <div
                          className={cn(
                            'min-w-0 flex-1',
                            registration && 'col-span-2 sm:col-span-1'
                          )}
                        >
                          <p
                            className={cn(
                              'truncate text-sm font-medium',
                              registration &&
                                'max-sm:[overflow-wrap:anywhere] max-sm:whitespace-normal'
                            )}
                            title={m.productName}
                          >
                            {m.productName}
                          </p>
                          <p
                            className={cn(
                              'truncate text-xs text-muted-foreground',
                              registration &&
                                'max-sm:[overflow-wrap:anywhere] max-sm:whitespace-normal'
                            )}
                            title={m.optionName}
                          >
                            {m.optionName}
                          </p>
                        </div>
                        <div
                          className={cn(
                            'flex shrink-0 items-center gap-1 text-xs text-muted-foreground',
                            registration && 'min-w-0 shrink sm:shrink-0'
                          )}
                        >
                          <div className="flex shrink-0 items-center rounded-md border bg-background">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className={cn(
                                'h-8 w-7 rounded-r-none',
                                registration && 'h-11 w-11 sm:h-8 sm:w-7'
                              )}
                              onClick={() => updateManualQty(m.optionId, m.quantity - 1)}
                              disabled={submitting || m.quantity <= 1}
                              title="수량 감소"
                              aria-label="수량 감소"
                            >
                              <Minus className="h-3.5 w-3.5" />
                            </Button>
                            <Input
                              type="number"
                              min={1}
                              value={m.quantity}
                              onChange={(e) =>
                                updateManualQty(m.optionId, Number(e.target.value) || 1)
                              }
                              className={cn(
                                'h-8 w-10 [appearance:textfield] rounded-none border-0 text-center text-xs shadow-none focus-visible:ring-0 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none',
                                registration && 'h-11 w-11 sm:h-8 sm:w-10'
                              )}
                              title="1 주문당 수량"
                              aria-label="1 주문당 수량"
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className={cn(
                                'h-8 w-7 rounded-l-none',
                                registration && 'h-11 w-11 sm:h-8 sm:w-7'
                              )}
                              onClick={() => updateManualQty(m.optionId, m.quantity + 1)}
                              disabled={submitting}
                              title="수량 증가"
                              aria-label="수량 증가"
                            >
                              <Plus className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                          <div
                            className={cn(
                              'contents',
                              registration &&
                                'max-sm:flex max-sm:min-w-0 max-sm:flex-wrap max-sm:items-center max-sm:gap-x-1'
                            )}
                          >
                            <span>장 × {orderQty}개 =</span>
                            <span className="font-medium text-foreground">
                              {m.quantity * orderQty}개
                            </span>
                          </div>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className={cn(
                            'h-8 w-8 shrink-0',
                            registration && 'h-11 w-11 sm:h-8 sm:w-8'
                          )}
                          onClick={() => removeManualOption(m.optionId)}
                          disabled={submitting}
                          title="삭제"
                          aria-label="삭제"
                        >
                          <X className="h-4 w-4" />
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </TabsContent>
          </Tabs>

          {!forceAlias && (
            <label
              className={cn(
                'flex items-center gap-2 text-sm',
                registration && 'min-h-11 sm:min-h-0'
              )}
            >
              <Checkbox
                checked={saveAlias}
                onCheckedChange={(v) => setSaveAlias(v === true)}
                disabled={!channelSet}
              />
              <span className={channelSet ? undefined : 'text-muted-foreground'}>
                이 채널의 매칭 상품으로 저장하고 다음부터 자동 매칭
              </span>
            </label>
          )}
          {!channelSet && (
            <p className="text-xs text-muted-foreground">
              주문에 판매 채널이 지정되어 있지 않아 별칭을 저장할 수 없습니다
            </p>
          )}
          {tab === 'manual' && channelSet && (
            <p className="text-xs text-muted-foreground">
              저장 시 동일한 원본 상품명이 다음 업로드에서 동일한 옵션 조합으로 자동 매칭됩니다
            </p>
          )}
        </div>

        <DialogFooter className="min-w-0 shrink-0">
          {tab === 'manual' && (
            <Button
              type="button"
              onClick={saveManual}
              disabled={submitting || manualItems.length === 0}
              className={cn(registration && 'h-11 sm:h-9')}
            >
              {submitting ? '저장 중...' : '수동 매칭 저장'}
            </Button>
          )}
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
            className={cn(registration && 'h-11 sm:h-9')}
          >
            취소
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
