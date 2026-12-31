'use client'

import { useRef, useCallback, useEffect, useState } from 'react'
import { useBelowSm } from '@/hooks/use-below-sm'
import { MobileRegistrationList } from './mobile-registration-list'
import {
  getRegistrationRowValidation,
  isOwnReturnLocation,
  type RegistrationLocation,
} from './registration-validation'
import { OptionPickerDialog } from '@/components/sh/products/listings/option-picker-dialog'
import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Checkbox } from '@/components/ui/checkbox'
import { applyRangeSelection } from '@/lib/range-selection'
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
import {
  OrderProductNamesCell,
  OrderProductQtyCell,
  type OrderProduct,
} from '@/components/sh/shipping/order-product-fields'
import { cn } from '@/lib/utils'

export type OrderRow = {
  tempId: string
  shippingMethodId: string
  recipientName: string
  phone: string
  address: string
  postalCode: string
  deliveryMessage: string
  orderDate: string
  channelId: string
  orderNumber: string
  paymentAmount: string
  items: OrderProduct[]
  memo: string
  /** 교환 재발송 — 판매·발주 수요에서 빠지고 대조에서 원 주문과 짝지어진다 */
  orderType: 'NORMAL' | 'EXCHANGE'
  originalOrderNumber: string
  /** 회수 입고 위치('' = 입고 안 함). 3PL 위치면 기록하지 않는다 */
  returnLocationId: string
  returnOptionId: string
  /** 회수 상품 표시 이름(서버 값이 아니라 화면용) */
  returnOptionLabel?: string
}

type ShippingMethod = { id: string; name: string; locationId?: string | null }
type Channel = {
  id: string
  name: string
  requireOrderNumber: boolean
  requirePayment: boolean
  requireProducts: boolean
  requireOrderDate: boolean
}

type RegistrationTableProps = {
  editingId: string | null
  onEditingIdChange: (id: string | null) => void
  matchOpen?: boolean
  rows: OrderRow[]
  onChange: (rows: OrderRow[]) => void
  shippingMethods: ShippingMethod[]
  channels: Channel[]
  /** 활성 재고 위치 — 교환 회수 위치 선택·검증 */
  locations?: RegistrationLocation[]
  onRemove?: (tempId: string) => void | Promise<void>
  selectedIds?: Set<string>
  onSelectionChange?: (ids: Set<string>) => void
  onOpenMatch?: (row: OrderRow, itemIndex: number) => void
  onClearMatch?: (row: OrderRow, itemIndex: number) => void | Promise<void>
  // 저장된 DB 아이템 수량 변경 시 서버 PATCH 콜백
  onItemPatch?: (
    orderId: string,
    itemId: string,
    patch: { quantity: number }
  ) => void | Promise<void>
  // DB에 저장된 행의 셀 변경 시 즉시 서버 PATCH 콜백
  onRowPatch?: (orderId: string, patch: Record<string, unknown>) => void | Promise<void>
  // 상품 입력필드 추가 — 부모가 저장된 행이면 POST API 호출 등 처리
  onItemAdd?: (rowTempId: string) => void | Promise<void>
  // 상품 입력필드 삭제 — 부모가 저장된 아이템이면 DELETE API 호출 등 처리
  onItemRemove?: (rowTempId: string, index: number, item: OrderProduct) => void | Promise<void>
  // 신규 아이템 이름 blur 커밋 — 저장된 행이면 POST API 호출
  onItemNameCommit?: (
    rowTempId: string,
    index: number,
    name: string,
    item: OrderProduct
  ) => void | Promise<void>
}

let tempCounter = 0
export function createEmptyRow(): OrderRow {
  return {
    tempId: `temp-${++tempCounter}`,
    shippingMethodId: '',
    recipientName: '',
    phone: '',
    address: '',
    postalCode: '',
    deliveryMessage: '',
    // KST 오늘 — UTC 로 자르면 자정~오전 9시에 어제가 된다
    orderDate: new Date(Date.now() + 9 * 3_600_000).toISOString().split('T')[0],
    channelId: '',
    orderNumber: '',
    paymentAmount: '',
    items: [],
    memo: '',
    orderType: 'NORMAL',
    originalOrderNumber: '',
    returnLocationId: '',
    returnOptionId: '',
  }
}

const NO_VALUE = '__none__'
// 필수 필드 미입력 시 시각적 표시 (빨간 링)
const REQUIRED_INVALID = 'ring-2 ring-destructive/50 border-destructive/50'
// 입력값 앞쪽 공백 제거
const trimStart = (v: string) => v.replace(/^\s+/, '')
// 셀 공용 텍스트 입력(가로 초과 시 최대 2줄로 감싸짐) 스타일
const CELL_TEXTAREA =
  'field-sizing-content min-h-8 max-h-16 break-keep text-xs leading-tight px-2 py-1 resize-none md:text-xs shadow-none'

// 가로 스크롤 중에도 행을 식별할 수 있도록 체크박스·받는분 컬럼을 왼쪽에 고정.
// 아래로 지나가는 컬럼이 비쳐 보이면 안 되므로 배경은 반드시 불투명해야 한다.
const STICKY_CHECKBOX = 'sticky left-0 bg-background'
const STICKY_RECIPIENT = 'sticky bg-background'
// 행 선택 tint(bg-primary/5)는 반투명이라 고정 컬럼에 그대로 쓸 수 없다.
// 같은 결과색을 불투명하게 합성해 선택 표시를 유지한다.
const STICKY_SELECTED = 'bg-[color-mix(in_oklab,var(--primary)_5%,var(--background))]'
// 받는분의 left 오프셋은 체크박스 컬럼(w-10 = 40px) 렌더 여부에 따라 달라진다
const RECIPIENT_LEFT = { on: 40, off: 0 } as const

export function RegistrationTable({
  rows,
  onChange,
  shippingMethods,
  channels,
  locations = [],
  onRemove,
  selectedIds,
  onSelectionChange,
  onOpenMatch,
  onClearMatch,
  onItemPatch,
  onRowPatch,
  onItemAdd,
  onItemRemove,
  onItemNameCommit,
  editingId,
  onEditingIdChange,
  matchOpen = false,
}: RegistrationTableProps) {
  const isMobile = useBelowSm()
  const previousMobile = useRef(isMobile)
  useEffect(() => {
    if (
      previousMobile.current !== isMobile ||
      (editingId && !rows.some((r) => r.tempId === editingId))
    ) {
      onEditingIdChange(null)
    }
    previousMobile.current = isMobile
  }, [isMobile, editingId, rows, onEditingIdChange])

  const selectionEnabled = !!selectedIds && !!onSelectionChange
  const lastClickedIndexRef = useRef<number | null>(null)
  // onFocus 시 각 셀의 초기값 스냅샷 — key: `${tempId}:${field}`
  const focusSnapRef = useRef<Map<string, string>>(new Map())

  // DB 행에 대해 변경이 있을 때만 PATCH (onBlur 방식 셀용)
  const patchIfChanged = useCallback(
    (tempId: string, field: string, currentValue: string, patch: Record<string, unknown>) => {
      if (tempId.startsWith('temp-')) return
      if (!onRowPatch) return
      const snapKey = `${tempId}:${field}`
      const snapValue = focusSnapRef.current.get(snapKey)
      if (snapValue === undefined || snapValue === currentValue) return
      focusSnapRef.current.delete(snapKey)
      void onRowPatch(tempId, patch)
    },
    [onRowPatch]
  )

  function addRow() {
    const row = createEmptyRow()
    onChange([...rows, row])
    if (isMobile) onEditingIdChange(row.tempId)
  }

  function removeRow(tempId: string) {
    if (onRemove) {
      onRemove(tempId)
    } else {
      onChange(rows.filter((r) => r.tempId !== tempId))
    }
  }

  function toggleRow(tempId: string, index: number, shiftKey: boolean) {
    if (!onSelectionChange || !selectedIds) return
    const allKeys = rows.map((r) => r.tempId)
    const next = applyRangeSelection(
      selectedIds,
      allKeys,
      tempId,
      index,
      shiftKey,
      lastClickedIndexRef.current
    )
    lastClickedIndexRef.current = index
    onSelectionChange(next)
  }

  function toggleAll(checked: boolean) {
    if (!onSelectionChange) return
    if (checked) onSelectionChange(new Set(rows.map((r) => r.tempId)))
    else onSelectionChange(new Set())
  }

  const stickyRecipientStyle = {
    left: selectionEnabled ? RECIPIENT_LEFT.on : RECIPIENT_LEFT.off,
  }

  const allSelected = selectionEnabled && rows.length > 0 && selectedIds.size === rows.length
  const someSelected = selectionEnabled && selectedIds.size > 0 && selectedIds.size < rows.length

  function updateRow(tempId: string, field: keyof OrderRow, value: unknown) {
    onChange(rows.map((r) => (r.tempId === tempId ? { ...r, [field]: value } : r)))
  }
  function updateRowFields(tempId: string, patch: Partial<OrderRow>) {
    onChange(rows.map((r) => (r.tempId === tempId ? { ...r, ...patch } : r)))
  }
  const saved = (tempId: string) => !tempId.startsWith('temp-') && !!onRowPatch
  const [returnPickId, setReturnPickId] = useState<string | null>(null)

  function changeType(row: OrderRow, type: 'NORMAL' | 'EXCHANGE') {
    if (type === row.orderType) return
    if (type === 'NORMAL') {
      updateRowFields(row.tempId, {
        orderType: 'NORMAL',
        originalOrderNumber: '',
        returnLocationId: '',
        returnOptionId: '',
        returnOptionLabel: undefined,
      })
      if (saved(row.tempId)) void onRowPatch!(row.tempId, { orderType: 'NORMAL' })
      return
    }
    // 기본 회수 위치 = 배송 방식의 출고 위치(3PL 이면 결과적으로 기록 안 함), 없으면 입고 안 함
    const loc = shippingMethods.find((m) => m.id === row.shippingMethodId)?.locationId ?? ''
    const returnLocationId = locations.some((l) => l.id === loc) ? loc : ''
    updateRowFields(row.tempId, { orderType: 'EXCHANGE', returnLocationId })
    if (saved(row.tempId))
      void onRowPatch!(row.tempId, {
        orderType: 'EXCHANGE',
        returnLocationId: returnLocationId || null,
      })
  }

  function renderRowFields(row: OrderRow, mobile = false) {
    const {
      missingShipping,
      missingChannel,
      missingRecipient,
      missingPhone,
      missingAddress,
      missingProducts,
      missingQuantity,
      missingOrderDate,
      missingOrderNumber,
      missingPayment,
      missingOriginalOrderNumber,
      missingReturnOption,
      returnItemsNotSingle,
    } = getRegistrationRowValidation(row, channels, locations)

    const exchange = row.orderType === 'EXCHANGE'
    const ownReturn = isOwnReturnLocation(row, locations)
    const sub = 'text-xs text-muted-foreground'
    const triggerCls = mobile
      ? 'h-11 min-h-11 w-full min-w-0 text-sm'
      : 'h-8 w-full min-w-0 text-xs'
    return {
      orderType: (
        <div className="space-y-1">
          <Select
            value={row.orderType}
            onValueChange={(v) => changeType(row, v as 'NORMAL' | 'EXCHANGE')}
          >
            <SelectTrigger aria-label="주문 유형" className={triggerCls}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className={mobile ? '[&_[role=option]]:min-h-11' : undefined}>
              <SelectItem value="NORMAL">일반</SelectItem>
              <SelectItem value="EXCHANGE">교환</SelectItem>
            </SelectContent>
          </Select>
          {exchange && (
            <>
              <p className={sub}>원 주문번호</p>
              <Input
                aria-label="원 주문번호"
                className={cn(
                  mobile ? 'h-11 text-sm' : 'h-8 text-xs',
                  missingOriginalOrderNumber && REQUIRED_INVALID
                )}
                value={row.originalOrderNumber}
                onFocus={() => {
                  focusSnapRef.current.set(
                    `${row.tempId}:originalOrderNumber`,
                    row.originalOrderNumber
                  )
                }}
                onChange={(e) =>
                  updateRow(row.tempId, 'originalOrderNumber', trimStart(e.target.value))
                }
                onBlur={(e) => {
                  const current = e.target.value.trim()
                  patchIfChanged(row.tempId, 'originalOrderNumber', current, {
                    originalOrderNumber: current,
                  })
                }}
                maxLength={100}
                placeholder="원 주문번호 입력"
              />
              <p className={sub}>회수 위치</p>
              <Select
                value={row.returnLocationId || NO_VALUE}
                onValueChange={(v) => {
                  const id = v === NO_VALUE ? '' : v
                  updateRow(row.tempId, 'returnLocationId', id)
                  if (saved(row.tempId))
                    void onRowPatch!(row.tempId, { returnLocationId: id || null })
                }}
              >
                <SelectTrigger aria-label="회수 위치" className={triggerCls}>
                  <SelectValue placeholder="입고 안 함" />
                </SelectTrigger>
                <SelectContent className={mobile ? '[&_[role=option]]:min-h-11' : undefined}>
                  <SelectItem value={NO_VALUE}>입고 안 함(불량 등)</SelectItem>
                  {locations.map((l) => (
                    <SelectItem key={l.id} value={l.id}>
                      {l.name}
                      {l.type === 'THIRD_PARTY' ? '(기록 안 함)' : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {ownReturn && (
                <>
                  <p className={sub}>회수 상품</p>
                  <Button
                    type="button"
                    variant="outline"
                    className={cn(
                      'w-full justify-between font-normal',
                      mobile ? 'h-11 text-sm' : 'h-8 text-xs',
                      (missingReturnOption || returnItemsNotSingle) && REQUIRED_INVALID
                    )}
                    onClick={() => setReturnPickId(row.tempId)}
                  >
                    <span className="truncate">
                      {row.returnOptionId ? (row.returnOptionLabel ?? '선택됨') : '회수 상품 선택'}
                    </span>
                    <span className="shrink-0 text-muted-foreground">변경 ▸</span>
                  </Button>
                  {returnItemsNotSingle && (
                    <p className="text-xs text-destructive">
                      자사 회수는 상품 1개(판매채널 묶음 제외)만 가능합니다. 「입고 안 함」으로
                      바꾸세요.
                    </p>
                  )}
                </>
              )}
            </>
          )}
        </div>
      ),
      shippingMethod: (
        <Select
          value={row.shippingMethodId || NO_VALUE}
          onValueChange={(v) => {
            const newVal = v === NO_VALUE ? '' : v
            updateRow(row.tempId, 'shippingMethodId', newVal)
            if (!row.tempId.startsWith('temp-') && onRowPatch) {
              void onRowPatch(row.tempId, { shippingMethodId: newVal || null })
            }
          }}
        >
          <SelectTrigger
            aria-label="배송방식"
            className={cn(
              mobile ? 'h-11 min-h-11 w-full min-w-0 text-sm' : 'h-8 w-full min-w-0 text-xs',
              missingShipping && REQUIRED_INVALID
            )}
          >
            <SelectValue placeholder="선택" />
          </SelectTrigger>
          <SelectContent className={mobile ? '[&_[role=option]]:min-h-11' : undefined}>
            <SelectItem value={NO_VALUE}>선택</SelectItem>
            {shippingMethods.map((m) => (
              <SelectItem key={m.id} value={m.id}>
                {m.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ),
      channel: (
        <Select
          value={row.channelId || NO_VALUE}
          onValueChange={(v) => {
            const newVal = v === NO_VALUE ? '' : v
            updateRow(row.tempId, 'channelId', newVal)
            if (!row.tempId.startsWith('temp-') && onRowPatch) {
              void onRowPatch(row.tempId, { channelId: newVal || null })
            }
          }}
        >
          <SelectTrigger
            aria-label="판매채널"
            className={cn(
              mobile ? 'h-11 min-h-11 w-full min-w-0 text-sm' : 'h-8 w-full min-w-0 text-xs',
              missingChannel && REQUIRED_INVALID
            )}
          >
            <SelectValue placeholder="선택" />
          </SelectTrigger>
          <SelectContent className={mobile ? '[&_[role=option]]:min-h-11' : undefined}>
            <SelectItem value={NO_VALUE}>선택</SelectItem>
            {channels.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ),
      recipientName: (
        <Textarea
          aria-label="받는분"
          rows={1}
          className={cn(
            mobile ? 'min-h-11 resize-y text-sm' : CELL_TEXTAREA,
            missingRecipient && REQUIRED_INVALID
          )}
          value={row.recipientName}
          onFocus={() => {
            focusSnapRef.current.set(`${row.tempId}:recipientName`, row.recipientName)
          }}
          onChange={(e) => updateRow(row.tempId, 'recipientName', trimStart(e.target.value))}
          onBlur={(e) => {
            const current = trimStart(e.target.value)
            patchIfChanged(row.tempId, 'recipientName', current, {
              recipientName: current,
              phone: row.phone,
              address: row.address,
            })
          }}
          placeholder="이름"
        />
      ),
      phone: (
        <Textarea
          aria-label="전화번호"
          rows={1}
          className={cn(
            mobile ? 'min-h-11 resize-y text-sm' : CELL_TEXTAREA,
            missingPhone && REQUIRED_INVALID
          )}
          value={row.phone}
          onFocus={() => {
            focusSnapRef.current.set(`${row.tempId}:phone`, row.phone)
          }}
          onChange={(e) => updateRow(row.tempId, 'phone', trimStart(e.target.value))}
          onBlur={(e) => {
            const current = trimStart(e.target.value)
            patchIfChanged(row.tempId, 'phone', current, {
              recipientName: row.recipientName,
              phone: current,
              address: row.address,
            })
          }}
          placeholder="010-0000-0000"
        />
      ),
      address: (
        <Textarea
          aria-label="주소"
          rows={1}
          className={cn(
            mobile ? 'min-h-11 resize-y text-sm' : CELL_TEXTAREA,
            missingAddress && REQUIRED_INVALID
          )}
          value={row.address}
          onFocus={() => {
            focusSnapRef.current.set(`${row.tempId}:address`, row.address)
          }}
          onChange={(e) => updateRow(row.tempId, 'address', trimStart(e.target.value))}
          onBlur={(e) => {
            const current = trimStart(e.target.value)
            patchIfChanged(row.tempId, 'address', current, {
              recipientName: row.recipientName,
              phone: row.phone,
              address: current,
            })
          }}
          placeholder="주소"
        />
      ),
      postalCode: (
        <Input
          aria-label="우편번호"
          inputMode="numeric"
          className={mobile ? 'h-11 text-sm tabular-nums' : 'h-8 text-xs tabular-nums'}
          value={row.postalCode}
          onFocus={() => {
            focusSnapRef.current.set(`${row.tempId}:postalCode`, row.postalCode)
          }}
          onChange={(e) =>
            updateRow(row.tempId, 'postalCode', e.target.value.replace(/[^0-9-]/g, ''))
          }
          onBlur={(e) => {
            const current = e.target.value.trim()
            patchIfChanged(row.tempId, 'postalCode', current, { postalCode: current })
          }}
          placeholder="12345"
        />
      ),
      deliveryMessage: (
        <Textarea
          aria-label="배송메시지"
          rows={1}
          className={mobile ? 'min-h-11 resize-y text-sm' : CELL_TEXTAREA}
          value={row.deliveryMessage}
          onFocus={() => {
            focusSnapRef.current.set(`${row.tempId}:deliveryMessage`, row.deliveryMessage)
          }}
          onChange={(e) => updateRow(row.tempId, 'deliveryMessage', trimStart(e.target.value))}
          onBlur={(e) => {
            const current = trimStart(e.target.value)
            patchIfChanged(row.tempId, 'deliveryMessage', current, {
              deliveryMessage: current,
            })
          }}
          placeholder="메시지"
        />
      ),
      products: (
        <OrderProductNamesCell
          mobile={mobile}
          onItemPatch={
            onItemPatch ? (itemId, patch) => onItemPatch(row.tempId, itemId, patch) : undefined
          }
          value={row.items}
          onChange={(items) => updateRow(row.tempId, 'items', items)}
          invalid={missingProducts}
          matchEnabled={!!row.channelId}
          onOpenMatch={(idx) => onOpenMatch?.(row, idx)}
          onClearMatch={onClearMatch ? (idx) => onClearMatch(row, idx) : undefined}
          onItemAdd={onItemAdd ? () => onItemAdd(row.tempId) : undefined}
          onItemRemove={
            onItemRemove ? (idx, item) => onItemRemove(row.tempId, idx, item) : undefined
          }
          onItemNameCommit={
            onItemNameCommit
              ? (idx, name, item) => onItemNameCommit(row.tempId, idx, name, item)
              : undefined
          }
        />
      ),
      quantity: (
        <OrderProductQtyCell
          value={row.items}
          onChange={(items) => updateRow(row.tempId, 'items', items)}
          onItemPatch={
            onItemPatch ? (itemId, patch) => onItemPatch(row.tempId, itemId, patch) : undefined
          }
          invalid={missingQuantity}
        />
      ),
      orderDate: (
        <Input
          aria-label="주문일자"
          className={cn(
            mobile ? 'h-11 text-sm' : 'h-8 text-xs',
            missingOrderDate && REQUIRED_INVALID
          )}
          type="date"
          value={row.orderDate}
          onChange={(e) => {
            const newVal = e.target.value
            updateRow(row.tempId, 'orderDate', newVal)
            if (!row.tempId.startsWith('temp-') && onRowPatch && newVal) {
              void onRowPatch(row.tempId, { orderDate: newVal })
            }
          }}
        />
      ),
      orderNumber: (
        <Textarea
          aria-label="주문번호"
          rows={1}
          className={cn(
            mobile ? 'min-h-11 resize-y text-sm' : CELL_TEXTAREA,
            missingOrderNumber && REQUIRED_INVALID
          )}
          value={row.orderNumber}
          onFocus={() => {
            focusSnapRef.current.set(`${row.tempId}:orderNumber`, row.orderNumber)
          }}
          onChange={(e) => updateRow(row.tempId, 'orderNumber', trimStart(e.target.value))}
          onBlur={(e) => {
            const current = trimStart(e.target.value)
            patchIfChanged(row.tempId, 'orderNumber', current, {
              orderNumber: current,
            })
          }}
          placeholder="주문번호"
        />
      ),
      paymentAmount: (
        <Input
          aria-label="결제금액"
          className={cn(
            mobile ? 'h-11 text-right text-sm' : 'h-8 text-right text-xs',
            missingPayment && REQUIRED_INVALID
          )}
          type="text"
          inputMode="numeric"
          value={row.paymentAmount ? Number(row.paymentAmount).toLocaleString('ko-KR') : ''}
          onFocus={() => {
            focusSnapRef.current.set(`${row.tempId}:paymentAmount`, row.paymentAmount)
          }}
          onChange={(e) => {
            const digits = e.target.value.replace(/[^0-9]/g, '')
            updateRow(row.tempId, 'paymentAmount', digits)
          }}
          onBlur={(e) => {
            const digits = e.target.value.replace(/[^0-9]/g, '')
            patchIfChanged(row.tempId, 'paymentAmount', digits, {
              paymentAmount: digits ? Number(digits) : null,
            })
          }}
          placeholder="금액"
        />
      ),
      memo: (
        <Textarea
          aria-label="메모"
          rows={1}
          className={mobile ? 'min-h-11 resize-y text-sm' : CELL_TEXTAREA}
          value={row.memo}
          onFocus={() => {
            focusSnapRef.current.set(`${row.tempId}:memo`, row.memo)
          }}
          onChange={(e) => updateRow(row.tempId, 'memo', trimStart(e.target.value))}
          onBlur={(e) => {
            const current = trimStart(e.target.value)
            patchIfChanged(row.tempId, 'memo', current, { memo: current })
          }}
          placeholder="메모"
        />
      ),
    }
  }

  const returnPickRow = rows.find((r) => r.tempId === returnPickId)
  const picker = (
    <OptionPickerDialog
      className={cn(
        'max-h-[90dvh] min-w-0 [overflow-wrap:anywhere] max-sm:p-4',
        'max-sm:[&_[data-slot=button]]:min-h-11 max-sm:[&_[data-slot=input]]:h-11',
        '[&_[data-slot=dialog-footer]]:shrink-0 [&_[data-slot=dialog-header]]:shrink-0 [&_[data-slot=dialog-header]]:pr-6',
        '[&_[data-slot=option-picker-body]]:min-w-0 [&_[data-slot=option-picker-body]]:overflow-y-auto',
        '[&_[data-slot=option-picker-list]]:min-h-0 [&_[data-slot=option-picker-list]]:flex-none [&_[data-slot=option-picker-list]]:overflow-visible'
      )}
      open={!!returnPickRow}
      onOpenChange={(o) => !o && setReturnPickId(null)}
      onPick={(opt) => {
        if (!returnPickRow) return
        updateRowFields(returnPickRow.tempId, {
          returnOptionId: opt.optionId,
          returnOptionLabel: `${opt.productName} · ${opt.optionName}`,
        })
        if (saved(returnPickRow.tempId))
          void onRowPatch!(returnPickRow.tempId, { returnOptionId: opt.optionId })
        setReturnPickId(null)
      }}
    />
  )
  if (isMobile) {
    const editingRow = rows.find((row) => row.tempId === editingId)
    return (
      <>
        <MobileRegistrationList
          rows={rows}
          channels={channels}
          locations={locations}
          selectedIds={selectedIds}
          selectionEnabled={selectionEnabled}
          allSelected={allSelected}
          someSelected={someSelected}
          onToggleAll={toggleAll}
          onToggleRow={toggleRow}
          onAdd={addRow}
          onRemove={removeRow}
          editingId={editingId}
          onEditingIdChange={onEditingIdChange}
          matchOpen={matchOpen}
          fields={editingRow ? renderRowFields(editingRow, true) : {}}
        />
        {picker}
      </>
    )
  }
  return (
    <div className="space-y-2">
      {picker}
      <div className="rounded-md border">
        <Table className="min-w-[1950px] table-fixed [&_td]:px-1 [&_td:first-child]:pl-2 [&_td:last-child]:pr-2 [&_th]:px-1 [&_th:first-child]:pl-2 [&_th:last-child]:pr-2">
          <TableHeader>
            <TableRow>
              {selectionEnabled && (
                <TableHead className={cn('w-10', STICKY_CHECKBOX, 'z-30')}>
                  <Checkbox
                    checked={allSelected ? true : someSelected ? 'indeterminate' : false}
                    onCheckedChange={(v) => toggleAll(v === true)}
                    aria-label="전체 선택"
                  />
                </TableHead>
              )}
              <TableHead className="w-[112px]">배송방식</TableHead>
              <TableHead className="w-[124px]">판매채널</TableHead>
              <TableHead className="w-[150px]">유형</TableHead>
              <TableHead
                className={cn('w-[112px]', STICKY_RECIPIENT, 'z-30')}
                style={stickyRecipientStyle}
              >
                받는분
              </TableHead>
              <TableHead className="w-[150px]">전화</TableHead>
              <TableHead className="w-[260px]">주소</TableHead>
              <TableHead className="w-[80px]">우편번호</TableHead>
              <TableHead className="w-[100px]">배송메시지</TableHead>
              <TableHead className="w-[240px]">상품</TableHead>
              <TableHead className="w-[64px]">수량</TableHead>
              <TableHead className="w-[120px]">주문일자</TableHead>
              <TableHead className="w-[104px]">주문번호</TableHead>
              <TableHead className="w-[116px]">결제금액</TableHead>
              <TableHead className="w-[140px]">메모</TableHead>
              <TableHead className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={selectionEnabled ? 16 : 15}
                  className="py-8 text-center text-muted-foreground"
                >
                  주문을 추가해 주세요
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row, idx) => {
                const fields = renderRowFields(row)

                return (
                  <TableRow
                    key={row.tempId}
                    className={cn(
                      '[&>td]:align-top',
                      selectionEnabled && selectedIds?.has(row.tempId) && 'bg-primary/5'
                    )}
                  >
                    {selectionEnabled && (
                      <TableCell
                        className={cn(
                          STICKY_CHECKBOX,
                          'z-20',
                          selectedIds?.has(row.tempId) && STICKY_SELECTED
                        )}
                      >
                        <Checkbox
                          checked={selectedIds?.has(row.tempId) ?? false}
                          onClick={(e: React.MouseEvent) => toggleRow(row.tempId, idx, e.shiftKey)}
                          onCheckedChange={() => {}}
                          aria-label="행 선택"
                          className="mt-1.5"
                        />
                      </TableCell>
                    )}
                    <TableCell>{fields.shippingMethod}</TableCell>
                    <TableCell>{fields.channel}</TableCell>
                    <TableCell>{fields.orderType}</TableCell>
                    <TableCell
                      className={cn(
                        STICKY_RECIPIENT,
                        'z-20',
                        selectionEnabled && selectedIds?.has(row.tempId) && STICKY_SELECTED
                      )}
                      style={stickyRecipientStyle}
                    >
                      {fields.recipientName}
                    </TableCell>
                    <TableCell>{fields.phone}</TableCell>
                    <TableCell>{fields.address}</TableCell>
                    <TableCell>{fields.postalCode}</TableCell>
                    <TableCell>{fields.deliveryMessage}</TableCell>
                    <TableCell>{fields.products}</TableCell>
                    <TableCell>{fields.quantity}</TableCell>
                    <TableCell>{fields.orderDate}</TableCell>
                    <TableCell>{fields.orderNumber}</TableCell>
                    <TableCell>{fields.paymentAmount}</TableCell>
                    <TableCell>{fields.memo}</TableCell>
                    <TableCell>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        aria-label="주문 삭제"
                        onClick={() => removeRow(row.tempId)}
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </TableCell>
                  </TableRow>
                )
              })
            )}
          </TableBody>
        </Table>
      </div>

      <Button variant="outline" size="sm" className="max-sm:min-h-11" onClick={addRow}>
        <Plus className="mr-1 h-4 w-4" />행 추가
      </Button>
    </div>
  )
}
