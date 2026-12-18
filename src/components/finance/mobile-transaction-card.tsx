'use client'

import { useState, type ReactNode } from 'react'
import { MoreHorizontal, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

type MobileTransactionCardProps = {
  label: string
  selected: boolean
  muted?: boolean
  selection: ReactNode
  amount: ReactNode
  details: ReactNode
  status: ReactNode
  classification: ReactNode
  memo: ReactNode
  extra?: ReactNode
  onDelete: () => void
  deleteLabel: string
  onUnlinkLiability?: () => void
}

/** 데이터와 편집 상태는 기존 행이 소유하고, 카드는 모바일 배치만 담당한다. */
export function MobileTransactionCard({
  label,
  selected,
  muted,
  selection,
  amount,
  details,
  status,
  classification,
  memo,
  extra,
  onDelete,
  deleteLabel,
  onUnlinkLiability,
}: MobileTransactionCardProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  return (
    <article
      aria-label={label}
      data-state={selected ? 'selected' : undefined}
      className={`min-w-0 rounded-lg border p-3 text-xs ${selected ? 'bg-muted/50' : ''} ${muted ? 'opacity-50' : ''}`}
    >
      <div className="flex items-start gap-2">
        {selection}
        <div className="min-w-0 flex-1 space-y-1 py-1">
          <p className="font-medium [overflow-wrap:anywhere] break-words">{label}</p>
          <div className="font-mono text-sm font-medium tabular-nums">{amount}</div>
        </div>
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="size-11 shrink-0"
              aria-label={`${label} 작업`}
            >
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          {/* WebKit의 바깥 탭을 받으며 아래 행의 동작으로 전달하지 않는다. */}
          {menuOpen && (
            <DropdownMenuPortal>
              <div
                aria-hidden="true"
                className="pointer-events-auto fixed inset-0 z-40"
                onPointerDown={(event) => {
                  event.preventDefault()
                  setMenuOpen(false)
                }}
              />
            </DropdownMenuPortal>
          )}
          <DropdownMenuContent align="end">
            {onUnlinkLiability && (
              <>
                <DropdownMenuItem className="min-h-11 min-w-11" onSelect={onUnlinkLiability}>
                  부채 연결 해제
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem
              variant="destructive"
              className="min-h-11 min-w-11"
              onSelect={onDelete}
            >
              <Trash2 className="size-3.5" />
              {deleteLabel}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="mt-1 space-y-2 [overflow-wrap:anywhere] break-words">
        <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
          {details}
          {status}
        </div>
        <div className="space-y-1">
          <span className="text-muted-foreground">계정과목</span>
          {classification}
        </div>
        <div className="space-y-1">
          <span className="text-muted-foreground">메모</span>
          {memo}
        </div>
        {extra}
      </div>
    </article>
  )
}
