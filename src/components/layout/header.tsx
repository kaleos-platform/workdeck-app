'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { ApprovalIndicator } from './approval-indicator'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Moon, Sun, LogOut, UserCog } from 'lucide-react'
import { useTheme } from 'next-themes'
import { useAuth } from '@/hooks/use-auth'
import type { DeckVariant } from '@/lib/deck-meta'
import { SETTINGS_ACCOUNT_PATH } from '@/lib/deck-routes'

type HeaderProps = {
  variant?: DeckVariant
}

export function Header({ variant = 'workdeck' }: HeaderProps) {
  const { user, signOut } = useAuth()

  if (!user) return null

  return (
    <HeaderContent
      variant={variant}
      email={user.email}
      name={user.user_metadata?.name}
      signOut={signOut}
    />
  )
}

export function HeaderContent({
  variant = 'workdeck',
  email,
  name,
  signOut,
}: HeaderProps & {
  email?: string
  name?: string
  signOut: () => void
}) {
  const pathname = usePathname()
  const { theme, setTheme } = useTheme()
  const initials = email?.charAt(0).toUpperCase() || '?'
  const isSalesContentDeck = variant === 'sales-content'
  // 로고는 사이드바로 이동했으므로 헤더는 우측 액션만 노출.
  // 자기 deck(workdeck)이 아닌 경우에만 My Deck로 돌아가는 버튼을 보인다.
  const isDeckVariant = variant !== 'workdeck'

  return (
    <header className="border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
      <div
        className={`flex items-center justify-end gap-2 px-4 ${isSalesContentDeck ? 'h-12' : 'h-14'}`}
      >
        {isDeckVariant && <ApprovalIndicator key={pathname} />}
        {isDeckVariant && (
          <Button asChild variant="outline" size="sm" className="h-11 sm:h-8">
            <Link href="/my-deck">내 워크덱</Link>
          </Button>
        )}

        <Button
          variant="ghost"
          size="icon"
          className="size-11 sm:size-9"
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          aria-label="테마 전환"
        >
          {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" className="size-11 rounded-full p-0 sm:size-8">
              <Avatar className="h-8 w-8">
                <AvatarFallback className="bg-gradient-to-br from-blue-600 to-cyan-500 text-white">
                  {initials}
                </AvatarFallback>
              </Avatar>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <div className="flex flex-col space-y-1 p-2">
              <p className="text-sm leading-none font-medium">{name || '사용자'}</p>
              <p className="text-xs leading-none text-muted-foreground">{email}</p>
            </div>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild className="cursor-pointer">
              <Link href={SETTINGS_ACCOUNT_PATH}>
                <UserCog className="mr-2 h-4 w-4" />
                계정 설정
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={signOut} className="cursor-pointer">
              <LogOut className="mr-2 h-4 w-4" />
              로그아웃
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  )
}
