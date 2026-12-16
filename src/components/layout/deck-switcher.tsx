'use client'

import Link from 'next/link'
import { Check, ChevronDown, Home, LayoutGrid } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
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

function DeckLabel({
  deck,
  current,
}: {
  deck: DeckSwitcherProps['decks'][number]
  current: boolean
}) {
  const meta = getDeckMeta(deck.id)
  return (
    <>
      <DeckChip gradient={meta?.gradient} icon={meta?.icon ?? LayoutGrid} />
      <span className="min-w-0 flex-1 truncate">{deck.name}</span>
      {current && <Check className="size-4 text-current" />}
    </>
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
      <ChevronDown className="size-4 flex-shrink-0 text-zinc-400 group-aria-expanded/switcher:rotate-180" />
    </button>
  )

  if (mobile && !collapsed) {
    const row = 'flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-sm'
    return (
      <Collapsible className="w-full min-w-0">
        <CollapsibleTrigger asChild className="group/switcher max-w-[calc(100%-2.5rem)]">
          {trigger}
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-1 max-h-[min(40dvh,20rem)] overflow-y-auto rounded-lg bg-white/5 p-1">
          <Link href="/my-deck" onClick={onNavigate} className={cn(row, 'hover:bg-white/10')}>
            <Home className="mx-1.5 size-4" />내 워크덱 홈
          </Link>
          <hr className="my-1 border-white/10" />
          {decks.map((deck) =>
            deck.id === variant ? (
              <button
                key={deck.id}
                type="button"
                disabled
                aria-current="true"
                className={cn(row, 'bg-white/10')}
              >
                <DeckLabel deck={deck} current />
              </button>
            ) : (
              <Link
                key={deck.id}
                href={getDeckHref(deck.id)}
                onClick={onNavigate}
                className={cn(row, 'hover:bg-white/10')}
              >
                <DeckLabel deck={deck} current={false} />
              </Link>
            )
          )}
        </CollapsibleContent>
      </Collapsible>
    )
  }

  const itemClass = 'min-h-11 hover:bg-white/10 focus:bg-white/10 focus:text-white'
  return (
    <DropdownMenu>
      {collapsed ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="right">업무 전환</TooltipContent>
        </Tooltip>
      ) : (
        <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      )}
      <DropdownMenuContent
        align="start"
        side={collapsed ? 'right' : 'bottom'}
        className="max-h-[min(70vh,26rem)] w-64 overflow-y-auto border-white/10 bg-slate-900 text-white"
      >
        <DropdownMenuItem asChild className={itemClass} onSelect={() => onNavigate?.()}>
          <Link href="/my-deck">
            <Home className="size-4 text-current" />내 워크덱 홈
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator className="bg-white/10" />
        {decks.map((deck) => {
          const isCurrent = deck.id === variant
          const content = <DeckLabel deck={deck} current={isCurrent} />
          return isCurrent ? (
            <DropdownMenuItem
              key={deck.id}
              disabled
              className={cn(itemClass, 'data-[disabled]:opacity-100')}
            >
              {content}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              key={deck.id}
              asChild
              className={itemClass}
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
