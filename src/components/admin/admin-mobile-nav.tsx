'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { LogOut, Menu, UserCog } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'
import { useAdminSignOut } from '@/components/admin/admin-user-menu'

type NavItem = { href: string; label: string }

// /admin 은 정확히 일치, 나머지는 하위 경로까지(/admin/users/123 → 사용자).
function isCurrent(href: string, pathname: string) {
  if (href === '/admin') return pathname === '/admin'
  return pathname === href || pathname.startsWith(`${href}/`)
}

// 모바일(md 미만) 어드민 헤더: 메뉴 Sheet 트리거 + 현재 화면 이름.
// items 는 서버가 visibleAdminNav(permissions) 로 거른 결과 그대로 — 권한 판정은 여기서 하지 않는다.
export function AdminMobileNav({ items, email }: { items: NavItem[]; email: string }) {
  const pathname = usePathname()
  const signOut = useAdminSignOut()
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(min-width: 768px)')
    const onChange = (event: MediaQueryListEvent) => {
      if (event.matches) setOpen(false)
    }
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])

  const current = items.find((item) => isCurrent(item.href, pathname))

  return (
    <div className="flex min-w-0 items-center gap-2 md:hidden">
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-11"
            aria-label="메뉴 열기"
          >
            <Menu className="size-5" aria-hidden="true" />
          </Button>
        </SheetTrigger>
        <SheetContent
          side="left"
          className="w-72 max-w-[85vw] gap-0 p-0"
          onClickCapture={(event) => {
            if ((event.target as HTMLElement).closest('a[href]')) setOpen(false)
          }}
        >
          <SheetTitle className="sr-only">메뉴</SheetTitle>
          <SheetDescription className="sr-only">다른 화면으로 이동합니다.</SheetDescription>
          <nav aria-label="어드민 메뉴" className="flex flex-col gap-1 p-4 pt-12">
            {items.map((item) => {
              const active = isCurrent(item.href, pathname)
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  className={`flex min-h-11 items-center rounded-md px-3 text-sm ${
                    active
                      ? 'bg-accent font-medium text-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {item.label}
                </Link>
              )
            })}
          </nav>
          <div className="mt-auto flex flex-col gap-1 border-t p-4">
            <p className="truncate px-3 text-xs text-muted-foreground">{email}</p>
            <Link
              href="/admin/account"
              className="flex min-h-11 items-center gap-2 rounded-md px-3 text-sm text-muted-foreground hover:text-foreground"
            >
              <UserCog className="size-4" aria-hidden="true" />
              계정 설정
            </Link>
            <Button
              type="button"
              variant="ghost"
              className="min-h-11 justify-start gap-2 px-3 text-muted-foreground"
              onClick={signOut}
            >
              <LogOut className="size-4" aria-hidden="true" />
              로그아웃
            </Button>
          </div>
        </SheetContent>
      </Sheet>
      <span className="truncate text-sm font-semibold">
        {current?.label ?? '워크덱 운영 어드민'}
      </span>
    </div>
  )
}
