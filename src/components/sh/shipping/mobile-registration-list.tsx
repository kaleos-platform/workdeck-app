'use client'

import { useRef, type ReactNode } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet'
import type { OrderRow } from './registration-table'
import {
  isRegistrationRowComplete,
  isOrderProductMatched,
  type RegistrationChannel,
  type RegistrationLocation,
} from './registration-validation'

type Props = {
  rows: OrderRow[]
  channels: RegistrationChannel[]
  locations?: RegistrationLocation[]
  selectedIds?: Set<string>
  selectionEnabled: boolean
  allSelected: boolean
  someSelected: boolean
  onToggleAll: (checked: boolean) => void
  onToggleRow: (id: string, index: number, shiftKey: boolean) => void
  onAdd: () => void
  onRemove: (id: string) => void
  editingId: string | null
  onEditingIdChange: (id: string | null) => void
  matchOpen: boolean
  fields: Record<string, ReactNode>
}

const groups = [
  {
    title: '배송 설정',
    fields: [
      ['shippingMethod', '배송방식'],
      ['channel', '판매채널'],
    ],
  },
  {
    title: '받는분 정보',
    fields: [
      ['recipientName', '받는분'],
      ['phone', '전화번호'],
      ['address', '주소'],
      ['postalCode', '우편번호'],
      ['deliveryMessage', '배송메시지'],
    ],
  },
  {
    title: '상품',
    fields: [['products', '상품별 이름 · 수량 · 매칭']],
  },
  {
    title: '주문 정보',
    fields: [
      ['orderDate', '주문일자'],
      ['orderType', '유형 · 교환 정보'],
      ['orderNumber', '주문번호'],
      ['paymentAmount', '결제금액'],
      ['memo', '메모'],
    ],
  },
]

export function MobileRegistrationList({
  rows,
  channels,
  locations = [],
  selectedIds,
  selectionEnabled,
  allSelected,
  someSelected,
  onToggleAll,
  onToggleRow,
  onAdd,
  onRemove,
  editingId,
  onEditingIdChange,
  matchOpen,
  fields,
}: Props) {
  const row = rows.find((item) => item.tempId === editingId)
  const returnFocus = useRef<HTMLButtonElement | null>(null)

  function close() {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    onEditingIdChange(null)
  }

  return (
    <div className={selectedIds?.size ? 'space-y-2 pb-[calc(40dvh+3rem)]' : 'space-y-2 pb-24'}>
      {selectionEnabled && (
        <label className="flex min-h-11 w-fit items-center gap-2 text-sm">
          <Checkbox
            aria-label="전체 선택"
            checked={allSelected ? true : someSelected ? 'indeterminate' : false}
            onCheckedChange={(value) => onToggleAll(value === true)}
          />
          전체 선택
        </label>
      )}
      {rows.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">주문을 추가해 주세요</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {rows.map((item, index) => (
            <li key={item.tempId} className="flex min-w-0 items-start gap-1 px-2 py-1">
              {selectionEnabled && (
                <label className="flex h-11 w-11 shrink-0 items-center justify-center">
                  <Checkbox
                    aria-label="행 선택"
                    checked={selectedIds?.has(item.tempId) ?? false}
                    onClick={(event) => onToggleRow(item.tempId, index, event.shiftKey)}
                    onCheckedChange={() => {}}
                  />
                </label>
              )}
              <button
                type="button"
                ref={(node) => {
                  if (node && item.tempId === editingId) returnFocus.current = node
                }}
                aria-label={`${item.recipientName || '받는분 미입력'} · ${item.orderNumber || `주문 ${index + 1}`} 편집`}
                className="min-h-11 min-w-0 flex-1 space-y-1 rounded-md px-2 py-2 text-left text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                onClick={(event) => {
                  returnFocus.current = event.currentTarget
                  onEditingIdChange(item.tempId)
                }}
              >
                <span className="block font-medium break-all">
                  {item.recipientName || '받는분 미입력'} ·{' '}
                  {item.orderNumber || `주문 ${index + 1}`}
                </span>
                <span className="block text-xs break-all text-muted-foreground">
                  {channels.find((c) => c.id === item.channelId)?.name || '판매채널 미지정'}
                </span>
                <span className="block text-xs break-all text-muted-foreground">
                  {item.items
                    .filter((product) => product.name)
                    .map((product) => `${product.name} ${product.quantity}개`)
                    .join(' · ') || '상품 미입력'}
                </span>
                <span className="flex flex-wrap gap-2 text-xs">
                  {!isRegistrationRowComplete(item, channels, locations) && (
                    <span className="text-destructive">필수 정보 누락</span>
                  )}
                  {item.items.some(
                    (product) => product.name && !isOrderProductMatched(product)
                  ) && (
                    <span className="text-amber-700 dark:text-amber-400">
                      미매칭{' '}
                      {
                        item.items.filter(
                          (product) => product.name && !isOrderProductMatched(product)
                        ).length
                      }
                      개
                    </span>
                  )}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <Button variant="outline" className="min-h-11" onClick={onAdd}>
        <Plus className="mr-1 size-4" />행 추가
      </Button>
      <Sheet
        open={!!row && !matchOpen}
        onOpenChange={(open) => {
          if (!open) close()
        }}
      >
        <SheetContent
          side="bottom"
          className="max-h-[90dvh] gap-0 rounded-t-lg [&>button:last-child]:hidden"
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            if (!matchOpen) returnFocus.current?.focus()
          }}
        >
          {row && (
            <>
              <SheetHeader className="shrink-0 flex-row items-start justify-between gap-2 border-b">
                <div className="min-w-0 space-y-1">
                  <SheetTitle className="text-sm break-all">
                    {row.recipientName || '받는분 미입력'} ·{' '}
                    {row.orderNumber ||
                      `주문 ${rows.findIndex((item) => item.tempId === row.tempId) + 1}`}
                  </SheetTitle>
                  <SheetDescription>주문 편집</SheetDescription>
                </div>
                <Button variant="outline" className="min-h-11 min-w-11 shrink-0" onClick={close}>
                  닫기
                </Button>
              </SheetHeader>
              <div className="min-h-0 space-y-5 overflow-y-auto px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
                {groups.map((group) => (
                  <section key={group.title} className="space-y-3">
                    <h3 className="text-sm font-medium">{group.title}</h3>
                    {group.fields.map(([key, label]) => (
                      <div key={key} className="space-y-1">
                        <div className="text-xs text-muted-foreground">{label}</div>
                        {fields[key]}
                      </div>
                    ))}
                  </section>
                ))}
                <div className="border-t pt-4">
                  <Button
                    variant="outline"
                    className="min-h-11 text-destructive"
                    onClick={() => onRemove(row.tempId)}
                  >
                    <Trash2 className="mr-1 size-4" />
                    주문 삭제
                  </Button>
                </div>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  )
}
