'use client'

import { useMemo } from 'react'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { cn } from '@/lib/utils'
import type { SupervisorCommissionShareRow } from '@/types'

const amountFormat = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

function formatAmount(amount: number, currency: string | null) {
  return `${currency === 'USD' ? 'USD' : 'CNY'} ${amountFormat.format(amount)}`
}

function statusLabel(status: SupervisorCommissionShareRow['status']) {
  if (status === 'confirmed') return '已确认'
  if (status === 'pending') return '待确认'
  if (status === 'rejected') return '已驳回'
  return status
}

function statusVariant(status: SupervisorCommissionShareRow['status']) {
  if (status === 'confirmed') return 'default' as const
  if (status === 'pending') return 'secondary' as const
  return 'outline' as const
}

interface MonthTotal {
  period: string
  confirmed: Map<string, number>
  pending: Map<string, number>
  rows: number
}

export function SupervisorCommissionShares({ rows }: { rows: SupervisorCommissionShareRow[] }) {
  const months = useMemo(() => {
    const map = new Map<string, MonthTotal>()
    for (const row of rows) {
      const total = map.get(row.period) ?? {
        period: row.period,
        confirmed: new Map<string, number>(),
        pending: new Map<string, number>(),
        rows: 0,
      }
      const bucket = row.status === 'confirmed' ? total.confirmed : row.status === 'pending' ? total.pending : null
      if (bucket) {
        const currency = row.currency === 'USD' ? 'USD' : 'CNY'
        bucket.set(currency, (bucket.get(currency) ?? 0) + row.supervisor_amount)
      }
      total.rows += 1
      map.set(row.period, total)
    }
    return [...map.values()].sort((left, right) => right.period.localeCompare(left.period))
  }, [rows])

  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold">下属订单主管分成</h2>
        <p className="text-sm text-muted-foreground">
          按结清快照展示；待确认记录为预告金额，业务员确认或财务直接结清后转为已确认。
        </p>
      </div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {months.map((month) => (
          <div key={month.period} className="rounded-xl border bg-card p-4 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold">{month.period}</span>
              <span className="text-xs text-muted-foreground">{month.rows} 条</span>
            </div>
            <div className="mt-2 space-y-1 text-sm">
              <div>
                已确认：
                {[...month.confirmed].map(([currency, amount]) => (
                  <span key={currency} className="ml-2 tabular-nums">{formatAmount(amount, currency)}</span>
                ))}
                {month.confirmed.size === 0 && <span className="ml-2 text-muted-foreground">—</span>}
              </div>
              <div className="text-muted-foreground">
                待确认：
                {[...month.pending].map(([currency, amount]) => (
                  <span key={currency} className="ml-2 tabular-nums">{formatAmount(amount, currency)}</span>
                ))}
                {month.pending.size === 0 && <span className="ml-2">—</span>}
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="rounded-xl border bg-card shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>归属月</TableHead>
              <TableHead>订单</TableHead>
              <TableHead>业务员</TableHead>
              <TableHead>产品</TableHead>
              <TableHead className="text-right">订单提成</TableHead>
              <TableHead className="text-right">主管比例</TableHead>
              <TableHead className="text-right">主管分成</TableHead>
              <TableHead>方式</TableHead>
              <TableHead>状态</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={`${row.item_id}-${row.period}`}>
                <TableCell className="whitespace-nowrap">{row.period}</TableCell>
                <TableCell className="whitespace-nowrap">{row.order_number}</TableCell>
                <TableCell className="whitespace-nowrap">{row.salesperson_name}</TableCell>
                <TableCell className="max-w-[220px] truncate" title={row.product_name}>{row.product_name}</TableCell>
                <TableCell className="text-right tabular-nums">{formatAmount(row.commission_amount, row.currency)}</TableCell>
                <TableCell className="text-right tabular-nums">{row.supervisor_rate}%</TableCell>
                <TableCell className={cn('text-right font-semibold tabular-nums')}>
                  {formatAmount(row.supervisor_amount, row.currency)}
                </TableCell>
                <TableCell className="whitespace-nowrap text-xs">
                  {row.supervisor_mode === 'split' ? '从提成划出' : '额外计提'}
                </TableCell>
                <TableCell>
                  <Badge variant={statusVariant(row.status)}>{statusLabel(row.status)}</Badge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}
