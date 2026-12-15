'use client'

import { useState, useTransition } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DateRangePicker } from '@/components/shared/date-range-picker'
import { Input } from '@/components/ui/input'
import { MultiSelectFilter } from '@/components/shared/multi-select-filter'
import { cn } from '@/lib/utils'
import { formatCountryName } from '@/lib/country-flags'
import type { CustomerGroup } from '@/types'
import type { OwnerOption } from '@/components/shared/owner-filter'

const NO_GROUP = '__none__'

export function CustomerFilters({
  groups,
  countries,
  owners = [],
  isAdmin = false,
  q,
  group,
  country,
  owner,
  amountMin,
  amountMax,
  lastOrderFrom,
  lastOrderTo,
  exchangeRate,
  onExchangeRateChange,
}: {
  groups: CustomerGroup[]
  countries: string[]
  owners?: OwnerOption[]
  isAdmin?: boolean
  q: string
  group: string[]
  country: string[]
  owner: string[]
  amountMin: string
  amountMax: string
  lastOrderFrom: string
  lastOrderTo: string
  exchangeRate: string
  onExchangeRateChange: (value: string) => void
}) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [keyword, setKeyword] = useState(q)
  const [isPending, startTransition] = useTransition()

  function pushParams(mutate: (p: URLSearchParams) => void) {
    const params = new URLSearchParams(searchParams.toString())
    mutate(params)
    const qs = params.toString()
    // startTransition：导航期间保持当前页面可交互，配合乐观勾选与渐变提示消除卡顿感
    startTransition(() => {
      router.push(qs ? `/customers?${qs}` : '/customers')
    })
  }

  function setParam(key: string, value: string) {
    pushParams((params) => {
      if (!value) params.delete(key)
      else params.set(key, value)
    })
  }

  function setParamList(key: string, values: string[]) {
    pushParams((params) => {
      if (values.length === 0) params.delete(key)
      else params.set(key, values.join(','))
    })
  }

  function submitSearch(e: React.FormEvent) {
    e.preventDefault()
    setParam('q', keyword.trim())
  }

  const hasFilter = Boolean(q || group.length || country.length || owner.length || amountMin || amountMax || lastOrderFrom || lastOrderTo)

  return (
    <div className={cn('flex flex-wrap items-center gap-3 transition-opacity', isPending && 'opacity-50')}>
      <form onSubmit={submitSearch} className="flex gap-2">
        <Input
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          placeholder="搜索客户名/公司/邮箱/电话…"
          className="w-64"
        />
        <Button type="submit" variant="outline" size="icon">
          <Search className="h-4 w-4" />
        </Button>
      </form>

      <MultiSelectFilter
        allLabel="全部分组"
        options={[
          { value: NO_GROUP, label: '未分组' },
          ...groups.map((g) => ({ value: g.id, label: g.name })),
        ]}
        selected={group}
        onChange={(values) => setParamList('group', values)}
        className="w-40"
      />

      <MultiSelectFilter
        allLabel="全部国家"
        options={countries.map((c) => ({ value: c, label: formatCountryName(c) }))}
        selected={country}
        onChange={(values) => setParamList('country', values)}
        className="w-40"
      />

      <Input type="number" min="0" defaultValue={amountMin} placeholder="近一年金额最低" className="w-36" onBlur={(event) => setParam('amountMin', event.target.value)} />
      <Input type="number" min="0" defaultValue={amountMax} placeholder="近一年金额最高" className="w-36" onBlur={(event) => setParam('amountMax', event.target.value)} />
      <DateRangePicker
        from={lastOrderFrom}
        to={lastOrderTo}
        nameFrom="lastOrderFrom"
        nameTo="lastOrderTo"
        label="上次下单时间"
        className="w-64"
        onChange={({ from, to }) => pushParams((params) => {
          if (from) params.set('lastOrderFrom', from)
          else params.delete('lastOrderFrom')
          if (to) params.set('lastOrderTo', to)
          else params.delete('lastOrderTo')
        })}
      />

      {isAdmin && (
        <MultiSelectFilter
          allLabel="全部账号"
          options={owners.map((o) => ({ value: o.id, label: o.label }))}
          selected={owner}
          onChange={(values) => setParamList('owner', values)}
          className="w-44"
        />
      )}

      {hasFilter && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setKeyword('')
            router.push('/customers')
          }}
        >
          <X className="h-4 w-4" />
          清除筛选
        </Button>
      )}

      <div className="flex items-center gap-2">
        <label
          htmlFor="customer-usd-cny-rate"
          className="whitespace-nowrap text-sm font-medium text-muted-foreground"
        >
          USD→CNY 汇率
        </label>
        <Input
          id="customer-usd-cny-rate"
          type="number"
          step="0.0001"
          min="0"
          inputMode="decimal"
          placeholder="填写后美金按此汇率折算为人民币"
          value={exchangeRate}
          onChange={(event) => onExchangeRateChange(event.target.value)}
          className="w-[250px] border-amber-300 bg-amber-50 font-semibold text-amber-950 focus-visible:ring-amber-400"
        />
        <span className="whitespace-nowrap text-xs text-muted-foreground">
          仅当前页面查看，不保存
        </span>
      </div>
    </div>
  )
}
