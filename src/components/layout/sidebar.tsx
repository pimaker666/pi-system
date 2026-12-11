'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { ChevronDown, PanelLeftClose, PanelLeftOpen, Search, X } from 'lucide-react'
import { filterNavItems, NAV_GROUPS } from '@/components/layout/nav-config'
import { NO_FINANCE_PAGE_ACCESS, type FinancePageAccess } from '@/lib/finance-permissions'
import { cn } from '@/lib/utils'
import type { UserRole } from '@/types'

export type SidebarMode = 'auto' | 'expanded' | 'collapsed'

const MODE_COOKIE = 'pi_sidebar_mode'
const COLLAPSED_GROUPS_KEY = 'pi_sidebar_collapsed_groups'

const WIDTH_CLASS: Record<SidebarMode, string> = {
  auto: 'w-16 md:w-[76px] xl:w-[248px]',
  expanded: 'w-16 md:w-60 xl:w-[248px]',
  collapsed: 'w-16 md:w-[76px]',
}

const ITEM_CLASS: Record<SidebarMode, string> = {
  auto: 'flex-col justify-center gap-1 px-1 py-1 md:min-h-11 xl:min-h-9 xl:flex-row xl:justify-start xl:gap-2.5 xl:px-2 xl:py-0',
  expanded:
    'flex-col justify-center gap-1 px-1 py-1 md:min-h-9 md:flex-row md:justify-start md:gap-2.5 md:px-2 md:py-0',
  collapsed: 'flex-col justify-center gap-1 px-1 py-1 md:min-h-11',
}

const ICON_CLASS: Record<SidebarMode, string> = {
  auto: 'h-5 w-5 md:h-[18px] md:w-[18px] xl:h-[17px] xl:w-[17px]',
  expanded: 'h-5 w-5 md:h-[17px] md:w-[17px]',
  collapsed: 'h-5 w-5 md:h-[19px] md:w-[19px]',
}

const LABEL_CLASS: Record<SidebarMode, string> = {
  auto: 'w-full text-center text-[10px] leading-3 md:hidden xl:block xl:w-auto xl:flex-1 xl:text-left xl:text-[13.5px] xl:leading-5',
  expanded:
    'w-full text-center text-[10px] leading-3 md:w-auto md:flex-1 md:text-left md:text-[13.5px] md:leading-5',
  collapsed: 'hidden',
}

const GROUP_LABEL_CLASS: Record<SidebarMode, string> = {
  auto: 'hidden xl:flex',
  expanded: 'hidden md:flex',
  collapsed: 'hidden',
}

const COLLAPSED_ITEMS_CLASS: Record<SidebarMode, string> = {
  auto: 'xl:hidden',
  expanded: 'md:hidden',
  collapsed: 'hidden',
}

const SEARCH_WRAP_CLASS: Record<SidebarMode, string> = {
  auto: 'hidden px-3 pb-2 pt-2.5 xl:block xl:px-3.5',
  expanded: 'hidden px-3 pb-2 pt-2.5 md:block xl:px-3.5',
  collapsed: 'hidden',
}

const BRAND_TEXT_CLASS: Record<SidebarMode, string> = {
  auto: 'hidden min-w-0 flex-1 xl:block',
  expanded: 'hidden min-w-0 flex-1 md:block',
  collapsed: 'hidden',
}

const HEADER_CLASS: Record<SidebarMode, string> = {
  auto: 'justify-center px-2 xl:justify-start xl:gap-2.5 xl:px-3.5',
  expanded: 'justify-center px-2 md:justify-start md:gap-2.5 md:px-3.5',
  collapsed: 'justify-center px-2',
}

const USER_TEXT_CLASS: Record<SidebarMode, string> = {
  auto: 'sr-only xl:not-sr-only',
  expanded: 'sr-only md:not-sr-only',
  collapsed: 'sr-only',
}

const BADGE_POSITION_CLASS: Record<SidebarMode, string> = {
  auto: 'absolute right-1 top-1 md:right-1.5 md:top-1.5 md:h-2 md:min-w-0 md:w-2 md:p-0 md:text-[0px] xl:static xl:ml-auto xl:h-[18px] xl:w-auto xl:min-w-[18px] xl:px-1.5 xl:text-[10.5px]',
  expanded: 'absolute right-1 top-1 md:static md:ml-auto',
  collapsed: 'absolute right-1 top-1 md:right-1.5 md:top-1.5 md:h-2 md:min-w-0 md:w-2 md:p-0 md:text-[0px]',
}

const NAV_CLASS: Record<SidebarMode, string> = {
  auto: 'space-y-3 px-2 py-2 md:py-2.5 xl:px-2.5',
  expanded: 'space-y-3 px-2 py-2 md:px-2.5',
  collapsed: 'space-y-2 px-2 py-2 md:py-2.5',
}

/** 折叠成图标栏时用细分隔线替代分组标题。 */
const GROUP_SECTION_CLASS: Record<SidebarMode, string> = {
  auto: 'border-t border-white/[0.06] pt-1.5 xl:border-t-0 xl:pt-0',
  expanded: '',
  collapsed: 'border-t border-white/[0.06] pt-1.5',
}

const FOOTER_CLASS: Record<SidebarMode, string> = {
  auto: 'flex flex-col items-center gap-2 p-2.5 xl:flex-row xl:justify-between xl:px-3.5 xl:py-3',
  expanded: 'flex flex-col items-center gap-2 p-2.5 md:flex-row md:justify-between md:px-3.5 md:py-3',
  collapsed: 'flex flex-col items-center gap-2 p-2.5',
}

const COLLAPSE_BTN_CLASS: Record<SidebarMode, string> = {
  auto: 'ml-auto hidden h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-white/10 hover:text-white xl:inline-flex',
  expanded:
    'ml-auto hidden h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-white/10 hover:text-white md:inline-flex',
  collapsed: 'hidden',
}

const EXPAND_BTN_CLASS: Record<SidebarMode, string> = {
  auto: 'hidden h-8 w-8 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-white/10 hover:text-white md:inline-flex xl:hidden',
  expanded: 'hidden',
  collapsed:
    'hidden h-8 w-8 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-white/10 hover:text-white md:inline-flex',
}

export const ROLE_LABELS: Record<UserRole, string> = {
  admin: '管理员',
  finance: '财务',
  supervisor: '业务主管',
  sales: '业务员',
  operations: '运营',
}

export function Sidebar({
  role,
  fullName,
  financeAccess = NO_FINANCE_PAGE_ACCESS,
  commissionAttentionCount = 0,
  approvalPendingCount = 0,
  mode: initialMode = 'auto',
}: {
  role: UserRole
  fullName: string | null
  financeAccess?: FinancePageAccess
  commissionAttentionCount?: number
  approvalPendingCount?: number
  mode?: SidebarMode
}) {
  const [mode, setMode] = useState<SidebarMode>(initialMode)
  const [query, setQuery] = useState('')
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set())
  const [groupsHydrated, setGroupsHydrated] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)

  const updateMode = (next: SidebarMode) => {
    setMode(next)
    document.cookie = `${MODE_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`
  }

  const pathname = usePathname()
  const items = useMemo(() => filterNavItems(role, financeAccess), [role, financeAccess])
  const groups = useMemo(
    () =>
      NAV_GROUPS.map((group) => ({
        ...group,
        items: items.filter((item) => group.hrefs.includes(item.href)),
      })).filter((group) => group.items.length > 0),
    [items],
  )
  const activeHref = items.reduce<string>((best, item) => {
    const matches = item.match
      ? item.match(pathname)
      : item.href === '/finance'
        ? pathname === item.href
        : pathname === item.href || pathname.startsWith(`${item.href}/`)
    return matches && item.href.length > best.length ? item.href : best
  }, '')
  const activeGroupKey =
    groups.find((group) => group.items.some((item) => item.href === activeHref))?.label ?? 'overview'

  const normalizedQuery = query.trim().toLowerCase()
  const filteredGroups = useMemo(() => {
    if (!normalizedQuery) return groups
    return groups
      .map((group) => {
        const groupMatches = group.label?.toLowerCase().includes(normalizedQuery) ?? false
        return {
          ...group,
          items: groupMatches
            ? group.items
            : group.items.filter((item) => item.label.toLowerCase().includes(normalizedQuery)),
        }
      })
      .filter((group) => group.items.length > 0)
  }, [groups, normalizedQuery])

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(COLLAPSED_GROUPS_KEY)
      const saved = raw ? (JSON.parse(raw) as unknown) : []
      if (Array.isArray(saved)) {
        setCollapsedGroups(new Set(saved.filter((value): value is string => typeof value === 'string')))
      }
    } catch {
      // 本地存储不可用时保持全部分组展开
    }
    setGroupsHydrated(true)
  }, [])

  useEffect(() => {
    if (!groupsHydrated) return
    try {
      window.localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify([...collapsedGroups]))
    } catch {
      // 忽略写入失败
    }
  }, [collapsedGroups, groupsHydrated])

  // 进入页面或路由变化时，确保当前路由所在分组是展开的。
  useEffect(() => {
    if (!groupsHydrated) return
    setCollapsedGroups((previous) => {
      if (!previous.has(activeGroupKey)) return previous
      const next = new Set(previous)
      next.delete(activeGroupKey)
      return next
    })
  }, [activeGroupKey, groupsHydrated, pathname])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      if (window.innerWidth < 768) return
      event.preventDefault()
      if (mode === 'collapsed' || (mode === 'auto' && window.innerWidth < 1280)) {
        updateMode('expanded')
      }
      window.setTimeout(() => searchRef.current?.focus(), 30)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mode])

  const toggleGroup = (key: string) => {
    setCollapsedGroups((previous) => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  return (
    <aside
      className={cn(
        'print-chrome hidden h-full shrink-0 flex-col border-r border-white/10 bg-[hsl(var(--sidebar-background))] text-slate-200 transition-[width] duration-200 md:flex',
        WIDTH_CLASS[mode],
      )}
    >
      <div className={cn('flex h-14 shrink-0 items-center border-b border-white/[0.07]', HEADER_CLASS[mode])}>
        <div
          className="grid h-7 w-7 shrink-0 grid-cols-2 grid-rows-2 place-content-center gap-0.5 rounded-[9px] bg-gradient-to-br from-blue-400 via-blue-600 to-blue-800 shadow-[0_4px_12px_rgba(37,99,235,0.45),inset_0_1px_0_rgba(255,255,255,0.35)]"
          aria-hidden="true"
        >
          <span className="h-[5px] w-[5px] rounded-[1.5px] bg-white/90" />
          <span className="h-[5px] w-[5px] rounded-[1.5px] bg-white/60" />
          <span className="h-[5px] w-[5px] rounded-[1.5px] bg-white/70" />
          <span className="h-[5px] w-[5px] rounded-[1.5px] bg-white/40" />
        </div>
        <div className={BRAND_TEXT_CLASS[mode]}>
          <div className="truncate text-[12.5px] font-extrabold tracking-[0.08em] text-white">PI SYSTEM</div>
          <div className="truncate text-[10px] leading-4 text-slate-400">业务 · 财务工作台</div>
        </div>
        <button
          type="button"
          onClick={() => updateMode('collapsed')}
          title="收起侧边栏"
          aria-label="收起侧边栏"
          className={COLLAPSE_BTN_CLASS[mode]}
        >
          <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className={SEARCH_WRAP_CLASS[mode]} role="search">
        <label className="flex h-[33px] cursor-text items-center gap-1.5 rounded-[9px] border border-white/[0.08] bg-white/[0.055] px-2.5 transition-colors focus-within:border-blue-400/50 focus-within:bg-white/[0.08]">
          <Search className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden="true" />
          <input
            ref={searchRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setQuery('')
                event.currentTarget.blur()
              }
            }}
            placeholder="搜索菜单…"
            aria-label="搜索菜单"
            className="min-w-0 flex-1 bg-transparent text-[12.5px] text-slate-100 outline-none placeholder:text-slate-500"
          />
          {query ? (
            <button
              type="button"
              onClick={() => {
                setQuery('')
                searchRef.current?.focus()
              }}
              title="清空搜索"
              aria-label="清空搜索"
              className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-slate-500 hover:bg-white/10 hover:text-slate-300"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          ) : (
            <kbd className="shrink-0 rounded border border-white/[0.12] border-b-2 px-1 py-px font-sans text-[9.5px] font-semibold text-slate-500">
              /
            </kbd>
          )}
        </label>
      </div>

      <nav
        className={cn(
          'min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-color:rgba(255,255,255,0.16)_transparent] [scrollbar-width:thin] [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-white/15 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar]:w-1.5',
          NAV_CLASS[mode],
        )}
        aria-label="主导航"
      >
        {filteredGroups.map((group, groupIndex) => {
          const key = group.label ?? 'overview'
          const collapsed = Boolean(normalizedQuery) ? false : collapsedGroups.has(key)
          const panelId = `nav-group-${groupIndex}`
          return (
            <section
              key={key}
              className={cn('space-y-0.5', group.label && GROUP_SECTION_CLASS[mode])}
              aria-label={group.label ?? '工作台'}
            >
              {group.label && (
                <button
                  type="button"
                  onClick={() => {
                    if (!normalizedQuery) toggleGroup(key)
                  }}
                  aria-expanded={!collapsed}
                  aria-controls={panelId}
                  className={cn(
                    'sticky top-0 z-10 mb-0.5 w-full items-center gap-1.5 rounded-md bg-[hsl(var(--sidebar-background))] px-2 pb-1 pt-1.5 text-left text-[10.5px] font-semibold tracking-[0.08em] text-slate-400/80 transition-colors hover:text-slate-300',
                    GROUP_LABEL_CLASS[mode],
                  )}
                >
                  <span className="truncate">{group.label}</span>
                  <ChevronDown
                    className={cn(
                      'ml-auto h-3 w-3 shrink-0 transition-transform duration-200',
                      normalizedQuery ? 'opacity-0' : 'opacity-60',
                      collapsed && '-rotate-90',
                    )}
                    aria-hidden="true"
                  />
                </button>
              )}
              <div id={panelId} className={cn('space-y-0.5', collapsed && COLLAPSED_ITEMS_CLASS[mode])}>
                {group.items.map((item) => {
                  const active = item.href === activeHref
                  const Icon = item.icon
                  const badgeCount =
                    item.attentionBadge === 'approval'
                      ? approvalPendingCount
                      : item.attentionBadge === 'commission' &&
                          (!item.attentionBadgeRoles || item.attentionBadgeRoles.includes(role))
                        ? commissionAttentionCount
                        : 0
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={item.label}
                      aria-label={badgeCount > 0 ? `${item.label}（${badgeCount}）` : item.label}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'group relative flex items-center rounded-lg font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300/70 focus-visible:ring-offset-2 focus-visible:ring-offset-[hsl(var(--sidebar-background))]',
                        ITEM_CLASS[mode],
                        active
                          ? 'bg-gradient-to-r from-blue-500/25 to-blue-500/[0.08] text-white shadow-[inset_3px_0_0_rgb(96,165,250)] ring-1 ring-inset ring-blue-400/20'
                          : 'text-slate-300 hover:bg-white/[0.06] hover:text-white',
                      )}
                    >
                      <Icon
                        className={cn(
                          'shrink-0 transition-colors',
                          ICON_CLASS[mode],
                          active ? 'text-blue-300' : 'text-slate-400 group-hover:text-slate-200',
                        )}
                        aria-hidden="true"
                      />
                      <span className={LABEL_CLASS[mode]}>{item.label}</span>
                      {badgeCount > 0 && (
                        <span
                          className={cn(
                            'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 text-[10px] font-bold leading-none',
                            BADGE_POSITION_CLASS[mode],
                            item.attentionBadge === 'commission'
                              ? 'bg-amber-400 text-amber-950 shadow-[0_0_0_2px_rgba(245,158,11,0.16)]'
                              : 'bg-red-600 text-white shadow-[0_0_0_2px_rgba(239,68,68,0.16)]',
                          )}
                        >
                          {badgeCount > 99 ? '99+' : badgeCount}
                        </span>
                      )}
                    </Link>
                  )
                })}
              </div>
            </section>
          )
        })}
        {normalizedQuery && filteredGroups.length === 0 && (
          <p className="px-3 py-6 text-center text-xs text-slate-500">没有匹配的菜单</p>
        )}
      </nav>

      <div className={cn('shrink-0 border-t border-white/[0.07] bg-black/10', FOOTER_CLASS[mode])}>
        <div className="flex min-w-0 items-center gap-2.5">
          <div
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-blue-500/20 text-xs font-semibold text-blue-100 ring-1 ring-white/10"
            aria-hidden="true"
          >
            {fullName?.slice(0, 1) || '用'}
          </div>
          <div className={cn('min-w-0', USER_TEXT_CLASS[mode])}>
            <div className="truncate text-[12.5px] font-semibold text-white" title={fullName ?? '用户'}>
              {fullName ?? '用户'}
            </div>
            <div className="mt-0.5 text-[10.5px] text-slate-400">{ROLE_LABELS[role]}</div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => updateMode('expanded')}
          title="展开侧边栏"
          aria-label="展开侧边栏"
          className={EXPAND_BTN_CLASS[mode]}
        >
          <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </aside>
  )
}
