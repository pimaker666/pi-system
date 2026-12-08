'use client'

import { useState, useTransition, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SHIPPING_LABELS } from '@/lib/daily-orders'
import type {
  SettledOrderFilterOptions,
  SettledOrderFilters,
} from '@/lib/business-order-settlements-server'
import type { DailyOrderShippingCategory } from '@/types'

export interface SettledOrderFiltersFormProps {
  filters: SettledOrderFilters
  periods: string[]
  options: SettledOrderFilterOptions
  view: 'detail' | 'summary'
}

const selectClass =
  'h-10 rounded-md border bg-background px-3 text-sm disabled:cursor-not-allowed disabled:opacity-60'

export function SettledOrderFiltersForm({
  filters,
  periods,
  options,
  view,
}: SettledOrderFiltersFormProps) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [periodFrom, setPeriodFrom] = useState(filters.periodFrom ?? '')
  const [periodTo, setPeriodTo] = useState(filters.periodTo ?? '')
  const [shop, setShop] = useState(filters.shop ?? '')
  const [salesperson, setSalesperson] = useState(filters.salesperson ?? '')
  const [category, setCategory] = useState<DailyOrderShippingCategory | ''>(filters.category ?? '')
  const [q, setQ] = useState(filters.q)

  // 年月下拉按倒序展示；起点晚于终点时交换语义交给服务端纠正。
  const periodOptions = periods

  function push(next: URLSearchParams) {
    if (view === 'summary') next.set('view', 'summary')
    const query = next.toString()
    startTransition(() => {
      router.push(query ? `/finance/settled-orders?${query}` : '/finance/settled-orders')
    })
  }

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const params = new URLSearchParams()
    if (periodFrom) params.set('periodFrom', periodFrom)
    if (periodTo) params.set('periodTo', periodTo)
    if (shop) params.set('shop', shop)
    if (salesperson) params.set('salesperson', salesperson)
    if (category) params.set('category', category)
    if (q.trim()) params.set('q', q.trim())
    push(params)
  }

  function clear() {
    setPeriodFrom('')
    setPeriodTo('')
    setShop('')
    setSalesperson('')
    setCategory('')
    setQ('')
    push(new URLSearchParams())
  }

  return (
    <form className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4" onSubmit={apply}>
      <div className="grid gap-1">
        <label className="text-xs text-muted-foreground" htmlFor="settled-period-from">
          结算年月
        </label>
        <div className="flex items-center gap-2">
          <select
            id="settled-period-from"
            value={periodFrom}
            onChange={(event) => setPeriodFrom(event.target.value)}
            className={selectClass}
          >
            <option value="">不限</option>
            {periodOptions.map((period) => (
              <option key={period} value={period}>
                {period}
              </option>
            ))}
          </select>
          <span className="text-xs text-muted-foreground">至</span>
          <select
            aria-label="结算年月终点"
            value={periodTo}
            onChange={(event) => setPeriodTo(event.target.value)}
            className={selectClass}
          >
            <option value="">不限</option>
            {periodOptions.map((period) => (
              <option key={period} value={period}>
                {period}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="grid gap-1">
        <label className="text-xs text-muted-foreground" htmlFor="settled-shop">
          店铺
        </label>
        <select
          id="settled-shop"
          value={shop}
          onChange={(event) => setShop(event.target.value)}
          className={selectClass}
        >
          <option value="">全部店铺</option>
          {options.shops.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-1">
        <label className="text-xs text-muted-foreground" htmlFor="settled-salesperson">
          业务员
        </label>
        <select
          id="settled-salesperson"
          value={salesperson}
          onChange={(event) => setSalesperson(event.target.value)}
          className={selectClass}
        >
          <option value="">全部业务员</option>
          {options.salespeople.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-1">
        <label className="text-xs text-muted-foreground" htmlFor="settled-category">
          发货分类
        </label>
        <select
          id="settled-category"
          value={category}
          onChange={(event) => setCategory(event.target.value as DailyOrderShippingCategory | '')}
          className={selectClass}
        >
          <option value="">全部</option>
          {(Object.keys(SHIPPING_LABELS) as DailyOrderShippingCategory[]).map((value) => (
            <option key={value} value={value}>
              {SHIPPING_LABELS[value]}
            </option>
          ))}
        </select>
      </div>
      <div className="grid min-w-48 flex-1 gap-1">
        <label className="text-xs text-muted-foreground" htmlFor="settled-q">
          搜索
        </label>
        <Input
          id="settled-q"
          value={q}
          onChange={(event) => setQ(event.target.value)}
          placeholder="订单号/平台单号/产品/SKU"
        />
      </div>
      <div className="flex items-center gap-2">
        <Button type="submit" disabled={pending}>
          筛选
        </Button>
        <Button type="button" variant="outline" disabled={pending} onClick={clear}>
          清空
        </Button>
      </div>
    </form>
  )
}
