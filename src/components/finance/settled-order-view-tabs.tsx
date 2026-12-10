'use client'

import { useTransition } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { cn } from '@/lib/utils'

export type SettledOrderView = 'detail' | 'summary' | 'multi'

const TABS: { value: SettledOrderView; label: string }[] = [
  { value: 'detail', label: '明细列表' },
  { value: 'summary', label: '汇总分析' },
  { value: 'multi', label: '多维总览' },
]

/**
 * 视图切换用按钮而不是服务端 Link：多维总览的维度只改地址栏，
 * 点击切换时以当前地址栏为准，避免把刚选好的维度重置掉。
 */
export function SettledOrderViewTabs({ view }: { view: SettledOrderView }) {
  const router = useRouter()
  const pathname = usePathname()
  const [pending, startTransition] = useTransition()

  function navigate(target: SettledOrderView) {
    if (target === view) return
    const params = new URLSearchParams(window.location.search)
    if (target === 'detail') params.delete('view')
    else params.set('view', target)
    if (target === 'multi' && !params.get('dimension1')) params.set('dimension1', 'shop')
    const query = params.toString()
    startTransition(() => {
      router.push(query ? `${pathname}?${query}` : pathname)
    })
  }

  return (
    <div className="inline-flex rounded-full border bg-card p-1 text-sm shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
      {TABS.map((tab) => (
        <button
          key={tab.value}
          type="button"
          disabled={pending}
          aria-pressed={view === tab.value}
          onClick={() => navigate(tab.value)}
          className={cn(
            'rounded-full px-4 py-1.5 transition disabled:cursor-wait',
            view === tab.value
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {tab.label}
        </button>
      ))}
    </div>
  )
}
