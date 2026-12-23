'use client'

import { useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import {
  Boxes,
  Building2,
  Calculator,
  FilePlus2,
  FileText,
  KeyRound,
  LogOut,
  Package,
  Scale,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ChangePasswordForm } from '@/components/settings/change-password-form'
import { logout } from '@/lib/actions/auth'
import { cn } from '@/lib/utils'

const PORTAL_GROUPS = [
  {
    label: 'PI 与工具',
    items: [
      { href: '/portal/pi/create', label: '开具 PI', icon: FilePlus2 },
      { href: '/portal/pi/history', label: 'PI 历史', icon: FileText },
      { href: '/portal/weight-calc', label: '计算重量', icon: Scale },
      { href: '/portal/quote', label: '报价计算', icon: Calculator },
    ],
  },
  {
    label: '产品',
    items: [
      { href: '/portal/products', label: '产品库', icon: Package },
      { href: '/portal/products/groups', label: '产品品类', icon: Boxes },
    ],
  },
  {
    label: '系统',
    items: [{ href: '/portal/settings', label: '公司设置', icon: Building2 }],
  },
]

function isActive(pathname: string, href: string) {
  if (href === '/portal/pi/history') {
    return pathname === href || pathname.startsWith('/portal/pi/') && pathname !== '/portal/pi/create'
  }
  return pathname === href || pathname.startsWith(`${href}/`)
}

export function PortalShell({
  customerName,
  customerCompany,
  email,
  children,
}: {
  customerName: string
  customerCompany: string | null
  email: string
  children: React.ReactNode
}) {
  const pathname = usePathname()
  const [passwordOpen, setPasswordOpen] = useState(false)
  const [pending, setPending] = useState(false)

  const nav = (
    <nav className="space-y-5">
      {PORTAL_GROUPS.map((group) => (
        <div key={group.label} className="space-y-1.5">
          <div className="px-3 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            {group.label}
          </div>
          {group.items.map((item) => {
            const Icon = item.icon
            const active = isActive(pathname, item.href)
            return (
              <Link
                key={item.href}
                href={item.href}
                className={cn(
                  'flex items-center gap-2.5 rounded-md px-3 py-2 text-sm transition-colors',
                  active
                    ? 'bg-primary text-primary-foreground font-medium'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {item.label}
              </Link>
            )
          })}
        </div>
      ))}
    </nav>
  )

  return (
    <div className="min-h-screen bg-muted/20">
      <header className="print-chrome sticky top-0 z-20 border-b bg-card">
        <div className="flex h-14 items-center justify-between gap-3 px-4 md:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary text-xs font-bold text-primary-foreground">
              JY
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold">客户门户</p>
              <p className="truncate text-xs text-muted-foreground">
                {customerCompany || customerName}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <div className="mr-1 hidden text-right sm:block">
              <p className="truncate text-xs font-medium">{customerName}</p>
              <p className="truncate text-[11px] text-muted-foreground">{email}</p>
            </div>
            <Button
              variant="ghost"
              size="icon"
              title="修改密码"
              aria-label="修改密码"
              onClick={() => setPasswordOpen(true)}
            >
              <KeyRound className="h-4 w-4" />
            </Button>
            <form
              action={async () => {
                setPending(true)
                await logout()
              }}
            >
              <Button type="submit" variant="ghost" size="sm" disabled={pending}>
                <LogOut className="h-4 w-4" />
                <span className="hidden sm:inline">退出</span>
              </Button>
            </form>
          </div>
        </div>
        <div className="print-chrome overflow-x-auto border-t px-3 py-1.5 lg:hidden">
          <div className="flex items-center gap-1">
            {PORTAL_GROUPS.flatMap((group) => group.items).map((item) => {
              const Icon = item.icon
              const active = isActive(pathname, item.href)
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={cn(
                    'flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs',
                    active
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:bg-muted',
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {item.label}
                </Link>
              )
            })}
          </div>
        </div>
      </header>

      <div className="mx-auto flex max-w-[1500px]">
        <aside className="print-hidden hidden w-56 shrink-0 border-r bg-card lg:block">
          <div className="sticky top-14 p-3">{nav}</div>
        </aside>
        <main className="min-w-0 flex-1 p-4 md:p-6">{children}</main>
      </div>

      <Dialog open={passwordOpen} onOpenChange={setPasswordOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>修改密码</DialogTitle>
          </DialogHeader>
          <ChangePasswordForm />
        </DialogContent>
      </Dialog>
    </div>
  )
}
