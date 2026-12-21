'use client'

import { useState, useTransition, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { MultiSelectFilter } from '@/components/shared/multi-select-filter'
import { SHIPPING_LABELS } from '@/lib/daily-orders'
import type {
  SettledOrderFilterOptions,
  SettledOrderFilters,
} from '@/lib/business-order-settlements-server'
import type { SettledMultiDimensions } from '@/lib/settled-order-summary'
import type { DailyOrderShippingCategory } from '@/types'

export interface SettledOrderFiltersFormProps {
  filters: SettledOrderFilters
  periods: string[]
  options: SettledOrderFilterOptions
  view: 'detail' | 'summary' | 'multi'
  multiDimensions: SettledMultiDimensions
}

const selectClass =
  'h-10 rounded-md border bg-background px-3 text-sm disabled:cursor-not-allowed disabled:opacity-60'

export function SettledOrderFiltersForm({
  filters,
  periods,
  options,
  view,
  multiDimensions,
}: SettledOrderFiltersFormProps) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [periodFrom, setPeriodFrom] = useState(filters.periodFrom ?? '')
  const [periodTo, setPeriodTo] = useState(filters.periodTo ?? '')
  const [shop, setShop] = useState<string[]>(filters.shop)
  const [salesperson, setSalesperson] = useState<string[]>(filters.salesperson)
  const [category, setCategory] = useState<DailyOrderShippingCategory[]>(filters.category)
  const [q, setQ] = useState(filters.q)

  // 年月下拉按倒序展示；起点晚于终点时交换语义交给服务端纠正。
  const periodOptions = periods

  function push(next: URLSearchParams) {
    if (view !== 'detail') next.set('view', view)
    if (view === 'multi') {
      // 多维总览的维度切换只改地址栏，不回服务端；提交筛选时以当前地址栏为准。
      const current = new URLSearchParams(window.location.search)
      const dimensions: [string, string | null, string | null] = [
        current.get('dimension1') || multiDimensions[0],
        current.get('dimension2') || multiDimensions[1],
        current.get('dimension3') || multiDimensions[2],
      ]
      next.set('dimension1', dimensions[0])
      if (dimensions[1]) next.set('dimension2', dimensions[1])
      if (dimensions[2]) next.set('dimension3', dimensions[2])
    }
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
    for (const value of shop) params.append('shop', value)
    for (const value of salesperson) params.append('salesperson', value)
    for (const value of category) params.append('category', value)
    if (q.trim()) params.set('q', q.trim())
    push(params)
  }

  function clear() {
    setPeriodFrom('')
    setPeriodTo('')
    setShop([])
    setSalesperson([])
    setCategory([])
    setQ('')
    push(new URLSearchParams())
  }

  return (
    <form className="flex flex-wrap items-end gap-3 rounded-xl border bg-card px-4 py-3" onSubmit={apply}>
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
      <div className="grid w-40 gap-1">
        <label className="text-xs text-muted-foreground">
          店铺
        </label>
        <MultiSelectFilter
          allLabel="全部店铺"
          options={options.shops.map((name) => ({ value: name, label: name }))}
          selected={shop}
          onChange={setShop}
          className="w-full"
        />
      </div>
      <div className="grid w-36 gap-1">
        <label className="text-xs text-muted-foreground">
          业务员
        </label>
        <MultiSelectFilter
          allLabel="全部业务员"
          options={options.salespeople.map((name) => ({ value: name, label: name }))}
          selected={salesperson}
          onChange={setSalesperson}
          className="w-full"
        />
      </div>
      <div className="grid w-36 gap-1">
        <label className="text-xs text-muted-foreground">
          发货分类
        </label>
        <MultiSelectFilter
          allLabel="全部发货分类"
          options={(Object.keys(SHIPPING_LABELS) as DailyOrderShippingCategory[]).map(
            (value) => ({ value, label: SHIPPING_LABELS[value] }),
          )}
          selected={category}
          onChange={(values) => setCategory(values as DailyOrderShippingCategory[])}
          className="w-full"
        />
      </div>
      <div className="grid min-w-48 flex-1 gap-1">
        <label className="text-xs text-muted-foreground" htmlFor="settled-q">
          搜索
        </label>
        <Input
          id="settled-q"
          value={q}
          onChange={(event) => setQ(event.target.value)}
          placeholder="订单号/平台单号/发货单号/产品/SKU"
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
