'use client'

import { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react'

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import type { BusinessOrderProfitRow } from '@/lib/actions/business-order-profit'
import {
  profitRatePercent,
  sortProfitRows,
  type ProfitSortDirection,
  type ProfitSortKey,
} from '@/lib/profit-range'

interface ProfitSortState {
  key: ProfitSortKey
  direction: ProfitSortDirection
}

const CNY = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

function money(value: number) {
  return `¥${CNY.format(value)}`
}

function percentText(value: number) {
  return `${value.toFixed(2)}%`
}

function SortableHead({
  label,
  sortKey,
  sort,
  onSort,
}: {
  label: string
  sortKey: ProfitSortKey
  sort: ProfitSortState | null
  onSort: (key: ProfitSortKey) => void
}) {
  const active = sort?.key === sortKey
  const direction = active ? sort.direction : null
  return (
    <TableHead
      className="sticky top-0 z-20 bg-background p-0 text-right shadow-sm"
      aria-sort={direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : 'none'}
    >
      <button
        type="button"
        className="flex h-11 w-full select-none items-center justify-end gap-1 whitespace-nowrap px-3 hover:text-foreground"
        onClick={() => onSort(sortKey)}
        title={`${label}：点击切换升序/降序`}
      >
        <span>{label}</span>
        {direction === 'asc' ? (
          <ArrowUp className="h-3.5 w-3.5 shrink-0" />
        ) : direction === 'desc' ? (
          <ArrowDown className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <ArrowUpDown className="h-3.5 w-3.5 shrink-0 opacity-40" />
        )}
      </button>
    </TableHead>
  )
}

export function ProfitRowsTable({ rows }: { rows: BusinessOrderProfitRow[] }) {
  const [sort, setSort] = useState<ProfitSortState | null>(null)

  const sortedRows = useMemo(
    () => (sort ? sortProfitRows(rows, sort.key, sort.direction) : rows),
    [rows, sort],
  )

  const toggleSort = (key: ProfitSortKey) =>
    setSort((current) =>
      current?.key === key
        ? { key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
        : { key, direction: 'asc' },
    )

  return (
    <Table className="min-w-[1280px]" containerClassName="max-h-[560px]">
      <TableHeader>
        <TableRow>
          <TableHead className="sticky top-0 z-20 bg-background shadow-sm">归属月</TableHead>
          <TableHead className="sticky top-0 z-20 bg-background shadow-sm">订单号</TableHead>
          <TableHead className="sticky top-0 z-20 bg-background shadow-sm">店铺</TableHead>
          <TableHead className="sticky top-0 z-20 bg-background shadow-sm">业务员</TableHead>
          <SortableHead label="实收" sortKey="received_amount" sort={sort} onSort={toggleSort} />
          <SortableHead label="产品成本" sortKey="product_cost" sort={sort} onSort={toggleSort} />
          <SortableHead label="运费成本" sortKey="freight_cost" sort={sort} onSort={toggleSort} />
          <SortableHead
            label="产品提成"
            sortKey="product_commission_amount"
            sort={sort}
            onSort={toggleSort}
          />
          <SortableHead
            label="运费提成"
            sortKey="freight_commission_amount"
            sort={sort}
            onSort={toggleSort}
          />
          <SortableHead label="手续费" sortKey="fee_amount" sort={sort} onSort={toggleSort} />
          <SortableHead label="利润" sortKey="profit_amount" sort={sort} onSort={toggleSort} />
          <SortableHead label="利润率" sortKey="profit_rate" sort={sort} onSort={toggleSort} />
        </TableRow>
      </TableHeader>
      <TableBody>
        {sortedRows.map((row) => (
          <TableRow key={row.order_id}>
            <TableCell>{row.profit_period}</TableCell>
            <TableCell className="font-medium">{row.external_order_number || row.order_number}</TableCell>
            <TableCell>{row.shop_name || '—'}</TableCell>
            <TableCell>{row.salesperson_name || '—'}</TableCell>
            <TableCell className="text-right tabular-nums">{money(row.received_amount)}</TableCell>
            <TableCell className="text-right tabular-nums">{money(row.product_cost)}</TableCell>
            <TableCell className="text-right tabular-nums">{money(row.freight_cost)}</TableCell>
            <TableCell className="text-right tabular-nums">{money(row.product_commission_amount)}</TableCell>
            <TableCell className="text-right tabular-nums">{money(row.freight_commission_amount)}</TableCell>
            <TableCell className="text-right tabular-nums">{money(row.fee_amount)}</TableCell>
            <TableCell className="text-right font-medium tabular-nums text-emerald-600">
              {money(row.profit_amount)}
            </TableCell>
            <TableCell className="text-right tabular-nums text-muted-foreground">
              {percentText(profitRatePercent(row))}
            </TableCell>
          </TableRow>
        ))}
        {rows.length === 0 && (
          <TableRow>
            <TableCell colSpan={12} className="py-12 text-center text-muted-foreground">
              所选范围暂无双结清订单
            </TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
  )
}
