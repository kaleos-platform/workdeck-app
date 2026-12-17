'use client'

import { useRef, useCallback } from 'react'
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
}

type ShippingMethod = { id: string; name: string }
type Channel = {
  id: string
  name: string
  requireOrderNumber: boolean
  requirePayment: boolean
  requireProducts: boolean
  requireOrderDate: boolean
}

type RegistrationTableProps = {
  rows: OrderRow[]
  onChange: (rows: OrderRow[]) => void
  shippingMethods: ShippingMethod[]
  channels: Channel[]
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
    orderDate: new Date().toISOString().split('T')[0],
    channelId: '',
    orderNumber: '',
    paymentAmount: '',
    items: [],
    memo: '',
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
}: RegistrationTableProps) {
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
    onChange([...rows, createEmptyRow()])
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

  return (
    <div className="space-y-2">
      <div className="rounded-md border">
        <Table className="min-w-[1800px] table-fixed [&_td]:px-1 [&_td:first-child]:pl-2 [&_td:last-child]:pr-2 [&_th]:px-1 [&_th:first-child]:pl-2 [&_th:last-child]:pr-2">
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
                  colSpan={selectionEnabled ? 15 : 14}
                  className="py-8 text-center text-muted-foreground"
                >
                  주문을 추가해 주세요
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row, idx) => {
                const channel = channels.find((c) => c.id === row.channelId)
                const requireOrderNumber = channel?.requireOrderNumber ?? false
                const requirePayment = channel?.requirePayment ?? false
                const requireOrderDate = channel?.requireOrderDate ?? false

                const validItems = row.items.filter((i) => i.name && i.quantity >= 1)
                const missingShipping = !row.shippingMethodId
                const missingChannel = !row.channelId
                const missingRecipient = !row.recipientName
                const missingPhone = !row.phone
                const missingAddress = !row.address
                const missingProducts = validItems.length === 0
                const missingQuantity = row.items.some(
                  (i) => i.name && (!i.quantity || i.quantity < 1)
                )
                const missingOrderDate = requireOrderDate && !row.orderDate
                const missingOrderNumber = requireOrderNumber && !row.orderNumber
                const missingPayment = requirePayment && !row.paymentAmount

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
                    <TableCell>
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
                          className={cn(
                            'h-8 w-full min-w-0 text-xs',
                            missingShipping && REQUIRED_INVALID
                          )}
                        >
                          <SelectValue placeholder="선택" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NO_VALUE}>선택</SelectItem>
                          {shippingMethods.map((m) => (
                            <SelectItem key={m.id} value={m.id}>
                              {m.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell>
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
                          className={cn(
                            'h-8 w-full min-w-0 text-xs',
                            missingChannel && REQUIRED_INVALID
                          )}
                        >
                          <SelectValue placeholder="선택" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NO_VALUE}>선택</SelectItem>
                          {channels.map((c) => (
                            <SelectItem key={c.id} value={c.id}>
                              {c.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell
                      className={cn(
                        STICKY_RECIPIENT,
                        'z-20',
                        selectionEnabled && selectedIds?.has(row.tempId) && STICKY_SELECTED
                      )}
                      style={stickyRecipientStyle}
                    >
                      <Textarea
                        rows={1}
                        className={cn(CELL_TEXTAREA, missingRecipient && REQUIRED_INVALID)}
                        value={row.recipientName}
                        onFocus={() => {
                          focusSnapRef.current.set(`${row.tempId}:recipientName`, row.recipientName)
                        }}
                        onChange={(e) =>
                          updateRow(row.tempId, 'recipientName', trimStart(e.target.value))
                        }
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
                    </TableCell>
                    <TableCell>
                      <Textarea
                        rows={1}
                        className={cn(CELL_TEXTAREA, missingPhone && REQUIRED_INVALID)}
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
                    </TableCell>
                    <TableCell>
                      <Textarea
                        rows={1}
                        className={cn(CELL_TEXTAREA, missingAddress && REQUIRED_INVALID)}
                        value={row.address}
                        onFocus={() => {
                          focusSnapRef.current.set(`${row.tempId}:address`, row.address)
                        }}
                        onChange={(e) =>
                          updateRow(row.tempId, 'address', trimStart(e.target.value))
                        }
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
                    </TableCell>
                    <TableCell>
                      <Input
                        inputMode="numeric"
                        className="h-8 text-xs tabular-nums"
                        value={row.postalCode}
                        onFocus={() => {
                          focusSnapRef.current.set(`${row.tempId}:postalCode`, row.postalCode)
                        }}
                        onChange={(e) =>
                          updateRow(
                            row.tempId,
                            'postalCode',
                            e.target.value.replace(/[^0-9-]/g, '')
                          )
                        }
                        onBlur={(e) => {
                          const current = e.target.value.trim()
                          patchIfChanged(row.tempId, 'postalCode', current, { postalCode: current })
                        }}
                        placeholder="12345"
                      />
                    </TableCell>
                    <TableCell>
                      <Textarea
                        rows={1}
                        className={CELL_TEXTAREA}
                        value={row.deliveryMessage}
                        onFocus={() => {
                          focusSnapRef.current.set(
                            `${row.tempId}:deliveryMessage`,
                            row.deliveryMessage
                          )
                        }}
                        onChange={(e) =>
                          updateRow(row.tempId, 'deliveryMessage', trimStart(e.target.value))
                        }
                        onBlur={(e) => {
                          const current = trimStart(e.target.value)
                          patchIfChanged(row.tempId, 'deliveryMessage', current, {
                            deliveryMessage: current,
                          })
                        }}
                        placeholder="메시지"
                      />
                    </TableCell>
                    <TableCell>
                      <OrderProductNamesCell
                        value={row.items}
                        onChange={(items) => updateRow(row.tempId, 'items', items)}
                        invalid={missingProducts}
                        matchEnabled={!!row.channelId}
                        onOpenMatch={(idx) => onOpenMatch?.(row, idx)}
                        onClearMatch={onClearMatch ? (idx) => onClearMatch(row, idx) : undefined}
                        onItemAdd={onItemAdd ? () => onItemAdd(row.tempId) : undefined}
                        onItemRemove={
                          onItemRemove
                            ? (idx, item) => onItemRemove(row.tempId, idx, item)
                            : undefined
                        }
                        onItemNameCommit={
                          onItemNameCommit
                            ? (idx, name, item) => onItemNameCommit(row.tempId, idx, name, item)
                            : undefined
                        }
                      />
                    </TableCell>
                    <TableCell>
                      <OrderProductQtyCell
                        value={row.items}
                        onChange={(items) => updateRow(row.tempId, 'items', items)}
                        onItemPatch={
                          onItemPatch
                            ? (itemId, patch) => onItemPatch(row.tempId, itemId, patch)
                            : undefined
                        }
                        invalid={missingQuantity}
                      />
                    </TableCell>
                    <TableCell>
                      <Input
                        className={cn('h-8 text-xs', missingOrderDate && REQUIRED_INVALID)}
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
                    </TableCell>
                    <TableCell>
                      <Textarea
                        rows={1}
                        className={cn(CELL_TEXTAREA, missingOrderNumber && REQUIRED_INVALID)}
                        value={row.orderNumber}
                        onFocus={() => {
                          focusSnapRef.current.set(`${row.tempId}:orderNumber`, row.orderNumber)
                        }}
                        onChange={(e) =>
                          updateRow(row.tempId, 'orderNumber', trimStart(e.target.value))
                        }
                        onBlur={(e) => {
                          const current = trimStart(e.target.value)
                          patchIfChanged(row.tempId, 'orderNumber', current, {
                            orderNumber: current,
                          })
                        }}
                        placeholder="주문번호"
                      />
                    </TableCell>
                    <TableCell>
                      <Input
                        className={cn('h-8 text-right text-xs', missingPayment && REQUIRED_INVALID)}
                        type="text"
                        inputMode="numeric"
                        value={
                          row.paymentAmount ? Number(row.paymentAmount).toLocaleString('ko-KR') : ''
                        }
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
                    </TableCell>
                    <TableCell>
                      <Textarea
                        rows={1}
                        className={CELL_TEXTAREA}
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
                    </TableCell>
                    <TableCell>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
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
