'use client'

import { useState, useTransition, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { MultiSelectFilter } from '@/components/shared/multi-select-filter'
import {
  PROFIT_MONTH_CODES,
  profitMonthLabel,
  profitRangeLabel,
} from '@/lib/profit-range'

interface ProfitRangeFilterProps {
  year: string
  monthCodes: string[]
  yearOptions: string[]
  /** 传入后由父级接管范围切换，同一自然年可直接本地筛选，避免整页服务端跳转。 */
  onRangeChange?: (year: string, monthCodes: string[]) => void
  /** 非利润主页复用时指定跳转路径，默认 /finance/profit。 */
  basePath?: string
}

const selectClass =
  'h-10 rounded-md border bg-background px-3 text-sm disabled:cursor-not-allowed disabled:opacity-60'

export function ProfitRangeFilter({
  year,
  monthCodes,
  yearOptions,
  onRangeChange,
  basePath = '/finance/profit',
}: ProfitRangeFilterProps) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const serverKey = `${year}|${monthCodes.join(',')}`
  const [syncedKey, setSyncedKey] = useState(serverKey)
  const [selectedYear, setSelectedYear] = useState(year)
  const [selectedMonths, setSelectedMonths] = useState(monthCodes)

  if (serverKey !== syncedKey) {
    // 浏览器前进/后退或外部链接进来时，以 URL 为准。
    setSyncedKey(serverKey)
    setSelectedYear(year)
    setSelectedMonths(monthCodes)
  }

  function push(nextYear: string, nextMonths: string[]) {
    const params = new URLSearchParams()
    params.set('year', nextYear)
    // 12 个月等价于全年，URL 保持简洁。
    if (nextMonths.length > 0 && nextMonths.length < 12) {
      params.set('months', nextMonths.join(','))
    }
    startTransition(() => {
      if (onRangeChange) {
        onRangeChange(nextYear, nextMonths)
      } else {
        router.push(`${basePath}?${params.toString()}`)
      }
    })
  }

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    push(selectedYear, selectedMonths)
  }

  function fullYear() {
    setSelectedMonths([])
    push(selectedYear, [])
  }

  return (
    <form
      className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4 shadow-[0_2px_8px_rgb(15_23_42/0.04)]"
      onSubmit={apply}
    >
      <div className="grid gap-1">
        <label className="text-xs text-muted-foreground" htmlFor="profit-year">
          年度
        </label>
        <select
          id="profit-year"
          value={selectedYear}
          onChange={(event) => setSelectedYear(event.target.value)}
          className={selectClass}
        >
          {yearOptions.map((option) => (
            <option key={option} value={option}>
              {option}年
            </option>
          ))}
        </select>
      </div>
      <div className="grid w-52 gap-1">
        <label className="text-xs text-muted-foreground">月份</label>
        <MultiSelectFilter
          allLabel="全年"
          options={PROFIT_MONTH_CODES.map((code) => ({
            value: code,
            label: profitMonthLabel(code),
          }))}
          selected={selectedMonths}
          onChange={(values) => setSelectedMonths(values.length >= 12 ? [] : values)}
          className="w-full"
        />
      </div>
      <div className="flex items-center gap-2 pb-0.5">
        <Button type="submit" disabled={pending}>
          筛选
        </Button>
        <Button type="button" variant="outline" disabled={pending} onClick={fullYear}>
          全年
        </Button>
      </div>
      <div className="ml-auto self-center text-xs text-muted-foreground">
        当前范围：{profitRangeLabel(selectedYear, selectedMonths)}
      </div>
    </form>
  )
}
