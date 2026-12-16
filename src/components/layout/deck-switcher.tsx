'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Check, ChevronDown, Home, LayoutGrid } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DECK_META, getDeckHref, getDeckMeta, type DeckVariant } from '@/lib/deck-meta'
import { cn } from '@/lib/utils'

type DeckSwitcherProps = {
  variant: DeckVariant
  decks: Array<{ id: string; name: string }>
  collapsed: boolean
  mobile?: boolean
  onNavigate?: () => void
}

function DeckChip({ gradient, icon: Icon }: { gradient?: string; icon: typeof LayoutGrid }) {
  return (
    <span
      className={cn(
        'flex size-7 flex-shrink-0 items-center justify-center rounded-md',
        gradient ? `bg-gradient-to-br ${gradient}` : 'bg-zinc-500'
      )}
    >
      <Icon className="size-4 text-white" />
    </span>
  )
}

/** 사이드바 상단 업무 전환 — 사용 중인 업무 목록과 내 워크덱 홈으로 이동한다. */
export function DeckSwitcher({
  variant,
  decks,
  collapsed,
  mobile = false,
  onNavigate,
}: DeckSwitcherProps) {
  const [open, setOpen] = useState(false)
  const meta = DECK_META[variant]
  // 목록·내 워크덱 카드와 같은 이름(DeckApp.name)을 쓴다. 목록에 없으면 메타 이름.
  const name = decks.find((deck) => deck.id === variant)?.name ?? meta.name
  const trigger = collapsed ? (
    <button
      type="button"
      aria-label="업무 전환"
      className="flex size-11 flex-shrink-0 items-center justify-center rounded-md transition hover:bg-white/10"
    >
      <DeckChip gradient={meta.gradient} icon={meta.icon} />
    </button>
  ) : (
    <button
      type="button"
      aria-label={`${name} — 업무 전환`}
      className="flex h-11 min-w-0 items-center gap-2 rounded-md px-1.5 text-white transition hover:bg-white/10"
    >
      <DeckChip gradient={meta.gradient} icon={meta.icon} />
      <span className="truncate text-sm leading-tight font-bold">{name}</span>
      <ChevronDown className="size-4 flex-shrink-0 text-zinc-400" />
    </button>
  )

  return (
    <DropdownMenu open={mobile ? open : undefined} onOpenChange={mobile ? setOpen : undefined}>
      {collapsed ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="right">업무 전환</TooltipContent>
        </Tooltip>
      ) : (
        <DropdownMenuTrigger
          asChild
          // 시트 안에서 누르는 순간 메뉴를 열면 손을 뗄 때 클릭이 배경으로 전달된다.
          onPointerDown={mobile ? (event) => event.preventDefault() : undefined}
          onClick={mobile ? () => setOpen((value) => !value) : undefined}
        >
          {trigger}
        </DropdownMenuTrigger>
      )}
      <DropdownMenuContent
        align="start"
        side={collapsed ? 'right' : 'bottom'}
        className="max-h-[min(70vh,26rem)] w-64 overflow-y-auto"
      >
        <DropdownMenuItem asChild className="min-h-11" onSelect={() => onNavigate?.()}>
          <Link href="/my-deck">
            <Home className="size-4" />내 워크덱 홈
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {decks.map((deck) => {
          const deckMeta = getDeckMeta(deck.id)
          const isCurrent = deck.id === variant
          const content = (
            <>
              <DeckChip gradient={deckMeta?.gradient} icon={deckMeta?.icon ?? LayoutGrid} />
              <span className="min-w-0 flex-1 truncate">{deck.name}</span>
              {isCurrent && <Check className="size-4" />}
            </>
          )
          return isCurrent ? (
            <DropdownMenuItem
              key={deck.id}
              disabled
              className="min-h-11 data-[disabled]:opacity-100"
            >
              {content}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              key={deck.id}
              asChild
              className="min-h-11"
              onSelect={() => onNavigate?.()}
            >
              <Link href={getDeckHref(deck.id)}>{content}</Link>
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
