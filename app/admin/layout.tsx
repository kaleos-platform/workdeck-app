import { notFound, redirect } from 'next/navigation'
import Link from 'next/link'
import { requireOperator } from '@/lib/admin/auth'
import { visibleAdminNav } from '@/lib/admin/permissions'
import { mfaStepUpPath } from '@/lib/auth/mfa-policy'
import { ThemeToggle } from '@/components/theme-toggle'
import { AdminUserMenu } from '@/components/admin/admin-user-menu'
import { AdminMobileNav } from '@/components/admin/admin-mobile-nav'

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const result = await requireOperator()
  if (!result.ok && result.reason === 'NOT_OPERATOR') {
    if (result.signedInEmail) redirect('/auth/admin-switch')
    notFound()
  }
  if (!result.ok && result.reason === 'MFA_REQUIRED') {
    redirect(mfaStepUpPath('/admin'))
  }

  const email = result.user.email
  // 기능 네비만 둔다(권한 있는 메뉴만). 계정 설정은 개인 설정이라 우측 사용자 메뉴로 뺐다.
  const navItems = visibleAdminNav(result.user.permissions)

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex h-14 items-center justify-between gap-3 border-b px-3 md:h-auto md:flex-wrap md:px-6 md:py-3">
        <AdminMobileNav items={navItems} email={email} />
        <div className="hidden min-w-0 flex-wrap items-center gap-4 md:flex">
          <span className="text-sm font-semibold">워크덱 운영 어드민</span>
          <nav className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {navItems.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="text-sm text-muted-foreground hover:text-foreground"
              >
                {item.label}
              </Link>
            ))}
          </nav>
        </div>
        <div className="flex items-center gap-1">
          <div className="hidden md:block">
            <AdminUserMenu email={email} />
          </div>
          <ThemeToggle className="size-11 md:size-9" />
        </div>
      </header>
      <main className="admin-touch flex-1 p-4 sm:p-8">{children}</main>
    </div>
  )
}
