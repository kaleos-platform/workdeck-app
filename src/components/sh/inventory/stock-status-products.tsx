'use client'

import { useMemo } from 'react'
import { ChevronLeft, ChevronRight, Pin, PinOff, Search } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import type { StockBrand } from './stock-status.types'
import { StockGradeMark } from './stock-status-grade'
import {
  STOCK_STATUS_BRAND_NONE,
  STOCK_STATUS_SORT_LABEL,
  stockStatusDisplayName,
  type StockStatusProductCard,
  type StockStatusSortMode,
} from './stock-status-view-model'

type Props = {
  products: StockStatusProductCard[]
  brands: StockBrand[]
  loading?: boolean
  emptyMessage?: string
  selectedProductId: string | null
  selectedBrandId: string | null
  selectedGroupId: string | null
  productQuery: string
  sort: StockStatusSortMode
  pinnedProductIds: string[]
  collapsed: boolean
  onSelectProduct: (productId: string | null) => void
  onToggleCollapsed: () => void
  onTogglePinned: (productId: string) => void
  onBrandChange: (brandId: string | null) => void
  onGroupChange: (groupId: string | null) => void
  onSearchChange: (q: string) => void
  onSortChange: (sort: StockStatusSortMode) => void
}

const QTY = new Intl.NumberFormat('ko-KR')
const PINNED_LABEL = '고정 상품'

export function StockStatusProducts({
  products,
  brands,
  loading,
  emptyMessage,
  selectedProductId,
  selectedBrandId,
  selectedGroupId,
  productQuery,
  sort,
  pinnedProductIds,
  collapsed,
  onSelectProduct,
  onToggleCollapsed,
  onTogglePinned,
  onBrandChange,
  onGroupChange,
  onSearchChange,
  onSortChange,
}: Props) {
  const pinnedSet = useMemo(() => new Set(pinnedProductIds), [pinnedProductIds])

  const groupOptions = useMemo(() => {
    if (selectedBrandId === null) {
      const seen = new Map<string, { id: string; name: string }>()
      for (const brand of brands) {
        for (const group of brand.groups) {
          if (!seen.has(group.id)) seen.set(group.id, { id: group.id, name: group.name })
        }
      }
      return Array.from(seen.values()).sort((a, b) => a.name.localeCompare(b.name, 'ko'))
    }

    if (selectedBrandId === STOCK_STATUS_BRAND_NONE) {
      const noneBrand = brands.find((brand) => brand.id === null)
      return noneBrand ? noneBrand.groups.map((group) => ({ id: group.id, name: group.name })) : []
    }

    const brand = brands.find((item) => item.id === selectedBrandId)
    return brand ? brand.groups.map((group) => ({ id: group.id, name: group.name })) : []
  }, [brands, selectedBrandId])

  const brandSelectValue =
    selectedBrandId === null
      ? '__all__'
      : selectedBrandId === ''
        ? STOCK_STATUS_BRAND_NONE
        : selectedBrandId
  const groupSelectValue = selectedGroupId ?? '__all__'

  const pinnedProducts = useMemo(
    () => products.filter((product) => pinnedSet.has(product.productId)),
    [pinnedSet, products]
  )
  const normalProducts = useMemo(
    () => products.filter((product) => !pinnedSet.has(product.productId)),
    [pinnedSet, products]
  )

  if (collapsed) {
    return (
      <div className="h-full">
        {/* lg+: 테이블 좌측 가장자리에 붙는 얇은 세로 탭 */}
        <div className="hidden h-full items-center lg:flex">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline"
                size="icon-sm"
                onClick={onToggleCollapsed}
                aria-label="상품 목록 열기"
                className="h-20 w-7 rounded-md text-muted-foreground hover:text-foreground"
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">상품 목록 열기</TooltipContent>
          </Tooltip>
        </div>
        {/* 좁은 화면(세로 스택): 가로 펼치기 바 */}
        <Button
          variant="outline"
          onClick={onToggleCollapsed}
          aria-label="상품 목록 열기"
          className="flex w-full items-center justify-center gap-1.5 lg:hidden"
        >
          <ChevronRight className="h-4 w-4" />
          상품 목록 열기
        </Button>
      </div>
    )
  }

  return (
    <Card className="flex h-full max-h-[480px] min-h-0 flex-col overflow-hidden lg:max-h-none">
      <CardHeader className="gap-3 border-b">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CardTitle className="text-sm">상품</CardTitle>
            <Badge variant="outline" className="rounded-full text-[11px] font-medium">
              {products.length}개
            </Badge>
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={onToggleCollapsed}
                aria-label="상품 목록 접기"
                className="text-muted-foreground hover:text-foreground"
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">상품 목록 접기</TooltipContent>
          </Tooltip>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={productQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="상품 검색"
            className="h-9 pl-9"
          />
        </div>

        <div className="grid gap-2 md:grid-cols-2">
          <Select
            value={brandSelectValue}
            onValueChange={(value) => {
              if (value === '__all__') onBrandChange(null)
              else onBrandChange(value)
            }}
          >
            <SelectTrigger className="h-9 w-full" aria-label="브랜드 필터">
              <SelectValue placeholder="전체 브랜드" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">전체 브랜드</SelectItem>
              {brands
                .filter((brand) => brand.id !== null)
                .map((brand) => (
                  <SelectItem key={brand.id!} value={brand.id!}>
                    {brand.name}
                  </SelectItem>
                ))}
              {brands.some((brand) => brand.id === null) && (
                <SelectItem value={STOCK_STATUS_BRAND_NONE}>브랜드 없음</SelectItem>
              )}
            </SelectContent>
          </Select>

          <Select
            value={groupSelectValue}
            onValueChange={(value) => onGroupChange(value === '__all__' ? null : value)}
          >
            <SelectTrigger className="h-9 w-full" aria-label="카테고리 필터">
              <SelectValue placeholder="전체 카테고리" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">전체 카테고리</SelectItem>
              {groupOptions.map((group) => (
                <SelectItem key={group.id} value={group.id}>
                  {group.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <Select value={sort} onValueChange={(value) => onSortChange(value as StockStatusSortMode)}>
          <SelectTrigger className="h-9 w-full" aria-label="정렬 기준">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(Object.keys(STOCK_STATUS_SORT_LABEL) as StockStatusSortMode[]).map((mode) => (
              <SelectItem key={mode} value={mode}>
                {STOCK_STATUS_SORT_LABEL[mode]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </CardHeader>

      <CardContent className="min-h-0 flex-1 overflow-y-auto p-2">
        {loading ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 4 }).map((_, index) => (
              <div key={index} className="h-24 animate-pulse rounded-lg bg-muted" />
            ))}
          </div>
        ) : products.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted-foreground">
            {emptyMessage ?? '상품 데이터가 없습니다'}
          </p>
        ) : (
          <div className="space-y-3">
            {pinnedProducts.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 px-2 text-[11px] font-medium text-muted-foreground">
                  <Pin className="h-3.5 w-3.5" />
                  {PINNED_LABEL}
                </div>
                <div className="space-y-1.5">
                  {pinnedProducts.map((product) => (
                    <ProductButton
                      key={product.productId}
                      product={product}
                      active={selectedProductId === product.productId}
                      pinned
                      onSelectProduct={onSelectProduct}
                      onTogglePinned={onTogglePinned}
                    />
                  ))}
                </div>
              </div>
            )}

            {pinnedProducts.length > 0 && normalProducts.length > 0 && (
              <div className="h-px bg-border" aria-hidden="true" />
            )}

            <div className="space-y-1.5">
              {normalProducts.map((product) => (
                <ProductButton
                  key={product.productId}
                  product={product}
                  active={selectedProductId === product.productId}
                  pinned={false}
                  onSelectProduct={onSelectProduct}
                  onTogglePinned={onTogglePinned}
                />
              ))}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

type ProductButtonProps = {
  product: StockStatusProductCard
  active: boolean
  pinned: boolean
  onSelectProduct: (productId: string | null) => void
  onTogglePinned: (productId: string) => void
}

function ProductButton({
  product,
  active,
  pinned,
  onSelectProduct,
  onTogglePinned,
}: ProductButtonProps) {
  return (
    <div
      className={cn(
        'w-full rounded-lg border px-3 py-2 text-left transition-colors',
        active
          ? 'border-primary/30 bg-muted/70 shadow-xs ring-1 ring-primary/10'
          : 'bg-card hover:bg-muted/40'
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <button
          type="button"
          aria-pressed={active}
          onClick={() => onSelectProduct(product.productId)}
          className="min-w-0 flex-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          <div className="space-y-0.5">
            <div className="truncate text-sm font-medium">{stockStatusDisplayName(product)}</div>
            <div className="truncate text-[11px] text-muted-foreground">
              {product.brandName ?? '브랜드 없음'} · {product.groupName} · 옵션{' '}
              {product.optionCount}
            </div>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <StockGradeMark grade={product.grade} daysOfCover={product.daysOfCover} />
            {/* 등급 라벨이 이미 '위험'을 말하므로 개수는 비율로만 — 같은 단어를 두 번 쓰지 않는다 */}
            {product.noStockOptionCount + product.riskOptionCount > 0 && (
              <span className="text-[11px] text-muted-foreground tabular-nums">
                조치 {product.noStockOptionCount + product.riskOptionCount}/{product.optionCount}
              </span>
            )}
          </div>
        </button>

        <div className="flex items-start gap-1.5">
          {/* 총 재고 — 전체 위치면 현재고 합, 위치 선택 시 그 위치 재고 합(view-model currentQty) */}
          <Badge
            variant="outline"
            className={cn(
              'rounded-full text-xs font-semibold tabular-nums',
              product.currentQty < 0 && 'text-destructive'
            )}
          >
            {QTY.format(product.currentQty)}개
          </Badge>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={pinned ? '상품 고정 해제' : '상품 고정'}
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              onTogglePinned(product.productId)
            }}
          >
            {pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
          </Button>
        </div>
      </div>
    </div>
  )
}
