'use client'

import { useState, useTransition } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Loader2, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { MultiSelectFilter } from '@/components/shared/multi-select-filter'
import { CountryFlag } from '@/components/shared/country-flag'
import { formatCountryName } from '@/lib/country-flags'
import { claimPublicCustomer } from '@/lib/actions/customers'
import { poolSourceLabel } from '@/lib/customer-duplicates'
import { formatDate } from '@/lib/utils'
import type { CustomerGroup } from '@/types'
import type { CustomerRow } from './customer-table'

const NO_GROUP = '__none__'

function publicSourceText(customer: CustomerRow) {
  const base =
    customer.public_release_source === 'departure'
      ? '离职自动回收'
      : customer.public_release_source === 'manual'
        ? '手动移入'
        : poolSourceLabel(customer.public_release_source)
  if (customer.public_released_from_name) {
    return `${base} · 原归属 ${customer.public_released_from_name}`
  }
  return base
}

export function PublicCustomerPool({
  customers,
  groups,
  countries,
  q,
  group,
  country,
  lastOrderMap,
}: {
  customers: CustomerRow[]
  groups: CustomerGroup[]
  countries: string[]
  q: string
  group: string[]
  country: string[]
  lastOrderMap: Record<string, string | null>
}) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [keyword, setKeyword] = useState(q)
  const [claimingId, setClaimingId] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  function pushParams(mutate: (params: URLSearchParams) => void) {
    const params = new URLSearchParams(searchParams.toString())
    params.set('pool', 'public')
    mutate(params)
    startTransition(() => {
      router.push(`/customers?${params.toString()}`)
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

  function submitSearch(event: React.FormEvent) {
    event.preventDefault()
    setParam('q', keyword.trim())
  }

  function clearFilters() {
    setKeyword('')
    pushParams((params) => {
      params.delete('q')
      params.delete('group')
      params.delete('country')
    })
  }

  function handleClaim(customer: CustomerRow) {
    setClaimingId(customer.id)
    startTransition(async () => {
      const result = await claimPublicCustomer(customer.id)
      setClaimingId(null)
      if (result.ok) {
        toast.success(`已捡入私海：${customer.name}`)
      } else {
        toast.error(result.error ?? '捡入失败')
      }
      router.refresh()
    })
  }

  const hasFilter = Boolean(q || group.length || country.length)

  return (
    <section className={isPending ? 'space-y-3 opacity-60 transition-opacity' : 'space-y-3'}>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-4 py-2.5 text-xs text-muted-foreground">
        <span>
          <b className="font-medium text-foreground">公海客户</b>：全部业务可见，可直接捡入私海
        </span>
        <span className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <i className="inline-block h-1.5 w-1.5 rounded-full bg-amber-500" />
            任何人可捡，先到先得
          </span>
          <span>同一客户仅能归属一人</span>
        </span>
      </div>

      <div className="overflow-hidden rounded-xl border bg-card">
        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
          <form onSubmit={submitSearch} className="flex gap-2">
            <Input
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="搜索客户名称、公司、邮箱、电话…"
              className="w-64"
            />
            <Button type="submit" variant="outline" size="icon" aria-label="搜索公海客户">
              <Search className="h-4 w-4" />
            </Button>
          </form>
          <MultiSelectFilter
            allLabel="全部分组"
            options={[
              { value: NO_GROUP, label: '未分组' },
              ...groups.map((entry) => ({ value: entry.id, label: entry.name })),
            ]}
            selected={group}
            onChange={(values) => setParamList('group', values)}
            className="w-40"
          />
          <MultiSelectFilter
            allLabel="全部国家"
            options={countries.map((entry) => ({
              value: entry,
              label: formatCountryName(entry),
            }))}
            selected={country}
            onChange={(values) => setParamList('country', values)}
            className="w-40"
          />
          {hasFilter && (
            <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>
              <X className="h-4 w-4" />
              清空筛选
            </Button>
          )}
        </div>

        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>客户</TableHead>
              <TableHead>国家</TableHead>
              <TableHead>分组</TableHead>
              <TableHead>最近成交</TableHead>
              <TableHead>来源</TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {customers.map((customer) => (
              <TableRow key={customer.id}>
                <TableCell>
                  <button
                    type="button"
                    className="block text-left text-sm font-semibold leading-snug hover:underline"
                    onClick={() =>
                      window.open(`/customers/${customer.id}`, '_blank', 'noopener,noreferrer')
                    }
                  >
                    {customer.name}
                  </button>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    {[customer.email, customer.phone].filter(Boolean).join(' · ') || '—'}
                  </div>
                  {customer.company && (
                    <div className="mt-0.5 text-xs text-muted-foreground">{customer.company}</div>
                  )}
                </TableCell>
                <TableCell>
                  <span className="flex items-center gap-1.5 text-sm">
                    <CountryFlag country={customer.country} />
                    {formatCountryName(customer.country)}
                  </span>
                </TableCell>
                <TableCell>
                  {customer.customer_groups ? (
                    <Badge variant="secondary" className="whitespace-nowrap">
                      {customer.customer_groups.name}
                    </Badge>
                  ) : (
                    <span className="text-muted-foreground">未分组</span>
                  )}
                </TableCell>
                <TableCell className="whitespace-nowrap text-sm text-muted-foreground tabular-nums">
                  {lastOrderMap[customer.id] ?? '—'}
                </TableCell>
                <TableCell>
                  <Badge
                    variant="outline"
                    className="border-amber-200 bg-amber-50 text-amber-800"
                  >
                    公海
                  </Badge>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {publicSourceText(customer)}
                    {customer.public_released_at
                      ? ` · ${formatDate(customer.public_released_at)}`
                      : ''}
                  </div>
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    type="button"
                    size="sm"
                    disabled={isPending}
                    onClick={() => handleClaim(customer)}
                  >
                    {claimingId === customer.id && isPending && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    )}
                    捡入私海
                  </Button>
                </TableCell>
              </TableRow>
            ))}
            {customers.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                  公海暂无符合条件的客户
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}
