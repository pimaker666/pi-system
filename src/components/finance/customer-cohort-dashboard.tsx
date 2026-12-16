'use client'

import { useState } from 'react'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { cn } from '@/lib/utils'
import type {
  BusinessPerformanceCustomerCohortRow,
  BusinessPerformanceNewCustomerFirstYearRow,
} from '@/types'

type LineCurrency = 'CNY' | 'USD'

const numberFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

const LINE_META = {
  CNY: {
    label: '1688',
    currencyName: '人民币',
    code: 'CNY',
    unitShort: '万元',
    accentText: 'text-orange-700',
    accentStrong: 'text-orange-700',
    softBg: 'bg-orange-50',
    border: 'border-orange-200',
    barNew: 'bg-gradient-to-t from-orange-600 to-orange-400',
    barOld: 'bg-orange-300',
    progress: 'bg-orange-500',
    track: 'bg-orange-100',
    dotNew: 'bg-orange-500',
    dotOld: 'bg-orange-300',
    dotUnbound: 'bg-slate-300',
    detailCard: 'border-orange-200 bg-gradient-to-b from-white to-orange-50/70',
    kpiAccent: 'border-orange-200 bg-gradient-to-b from-white to-orange-50/60',
    chip: 'border-orange-200 bg-orange-50 text-orange-700',
    miniBar: 'bg-orange-500',
    miniTrack: 'bg-orange-100',
    yearTotalCell: 'bg-orange-50/70 border-l border-dashed border-orange-200',
    selectedBar: 'bg-orange-50 ring-1 ring-inset ring-orange-200',
    xSelected: 'text-orange-700 font-semibold',
    badge: 'border-orange-200 bg-orange-50 text-orange-700',
    scopeBar: 'border-orange-200 bg-orange-50/70',
    scopeTag: 'border-orange-200 bg-white text-orange-700',
    scopeDot: 'bg-orange-500',
    lineBtnActive: 'border-orange-300 bg-orange-50 text-orange-700 shadow-sm',
  },
  USD: {
    label: '外贸',
    currencyName: '美元',
    code: 'USD',
    unitShort: '万美元',
    accentText: 'text-blue-700',
    accentStrong: 'text-blue-700',
    softBg: 'bg-blue-50',
    border: 'border-blue-200',
    barNew: 'bg-gradient-to-t from-blue-600 to-blue-400',
    barOld: 'bg-blue-300',
    progress: 'bg-blue-500',
    track: 'bg-blue-100',
    dotNew: 'bg-blue-500',
    dotOld: 'bg-blue-300',
    dotUnbound: 'bg-slate-300',
    detailCard: 'border-blue-200 bg-gradient-to-b from-white to-blue-50/70',
    kpiAccent: 'border-blue-200 bg-gradient-to-b from-white to-blue-50/60',
    chip: 'border-blue-200 bg-blue-50 text-blue-700',
    miniBar: 'bg-blue-500',
    miniTrack: 'bg-blue-100',
    yearTotalCell: 'bg-blue-50/70 border-l border-dashed border-blue-200',
    selectedBar: 'bg-blue-50 ring-1 ring-inset ring-blue-200',
    xSelected: 'text-blue-700 font-semibold',
    badge: 'border-blue-200 bg-blue-50 text-blue-700',
    scopeBar: 'border-blue-200 bg-blue-50/70',
    scopeTag: 'border-blue-200 bg-white text-blue-700',
    scopeDot: 'bg-blue-500',
    lineBtnActive: 'border-blue-300 bg-blue-50 text-blue-700 shadow-sm',
  },
} as const

function rowCurrency(row: { currency?: string }): LineCurrency {
  return row.currency === 'USD' ? 'USD' : 'CNY'
}

function formatMoney(value: number, currency: LineCurrency) {
  if (!Number.isFinite(value)) return '—'
  const symbol = currency === 'USD' ? '$' : '¥'
  return `${symbol}${numberFormat.format(Math.round(value))}`
}

function formatPercent(value: number | null) {
  return value === null || !Number.isFinite(value) ? '—' : `${Math.round(value * 100)}%`
}

function share(part: number, total: number) {
  return total > 0 ? part / total : null
}

function pickAmount(currency: LineCurrency, cny: number, usd: number) {
  return currency === 'USD' ? usd : cny
}

function amountCell(value: number, currency: LineCurrency, className?: string) {
  const empty = Math.round(value) === 0
  return (
    <span className={cn('tabular-nums', empty && 'text-slate-300', className)}>
      {empty ? '—' : formatMoney(value, currency)}
    </span>
  )
}

function NewCustomerFirstYearBlock({
  rows,
  currency,
  window: { from, to },
  explicit,
}: {
  rows: BusinessPerformanceNewCustomerFirstYearRow[]
  currency: LineCurrency
  window: { from: string; to: string }
  explicit: boolean
}) {
  const meta = LINE_META[currency]
  const firstAmount = (row: BusinessPerformanceNewCustomerFirstYearRow) =>
    pickAmount(currency, row.first_order_amount_cny, row.first_order_amount_usd)
  const followAmount = (row: BusinessPerformanceNewCustomerFirstYearRow) =>
    pickAmount(currency, row.follow_up_amount_cny, row.follow_up_amount_usd)
  const totalAmount = (row: BusinessPerformanceNewCustomerFirstYearRow) =>
    pickAmount(currency, row.first_year_amount_cny, row.first_year_amount_usd)

  const totals = rows.reduce(
    (acc, row) => ({
      customers: acc.customers + row.customer_count,
      firstOrders: acc.firstOrders + row.first_order_count,
      firstAmount: acc.firstAmount + firstAmount(row),
      followOrders: acc.followOrders + row.follow_up_order_count,
      followAmount: acc.followAmount + followAmount(row),
      totalOrders: acc.totalOrders + row.first_year_order_count,
      totalAmount: acc.totalAmount + totalAmount(row),
    }),
    {
      customers: 0,
      firstOrders: 0,
      firstAmount: 0,
      followOrders: 0,
      followAmount: 0,
      totalOrders: 0,
      totalAmount: 0,
    },
  )
  const followShare = share(totals.followAmount, totals.totalAmount)
  const firstShare = share(totals.firstAmount, totals.totalAmount)

  const displayRows = rows
    .slice()
    .sort((a, b) => b.period_key.localeCompare(a.period_key))
  const yearTotals = new Map<
    string,
    { customers: number; orders: number; amount: number; months: number }
  >()
  for (const row of rows) {
    const year = row.period_key.slice(0, 4)
    const acc = yearTotals.get(year) ?? { customers: 0, orders: 0, amount: 0, months: 0 }
    acc.customers += row.customer_count
    acc.orders += row.first_year_order_count
    acc.amount += totalAmount(row)
    acc.months += 1
    yearTotals.set(year, acc)
  }

  if (rows.length === 0) {
    return (
      <section className="rounded-xl border bg-card p-4 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold">选定区间新客户 · 首年成交</h3>
              <span className={cn('inline-flex h-[21px] items-center rounded-full border px-2 text-[10.5px] font-semibold', meta.chip)}>
                {meta.label} · {meta.currencyName}
              </span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              仅统计 {meta.label} 业务线（{meta.currencyName} {meta.code}）订单；首单日期落在区间内即算新客，首单起 12 个月内全部订单计入首年成交。
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[10.5px] text-slate-600">
            首单区间 <b>{from} ~ {to}</b>
            {explicit ? '（按所选下单日期）' : '（未选下单日期，默认今年年初至今）'}
          </span>
        </div>
        <div className="rounded-lg border border-dashed py-8 text-center text-xs text-muted-foreground">
          当前业务线在选定区间内暂无新客户首单
        </div>
      </section>
    )
  }

  return (
    <section className="rounded-xl border bg-card p-4 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold">选定区间新客户 · 首年成交</h3>
            <span className={cn('inline-flex h-[21px] items-center rounded-full border px-2 text-[10.5px] font-semibold', meta.chip)}>
              {meta.label} · {meta.currencyName}
            </span>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            仅统计 {meta.label} 业务线（{meta.currencyName} {meta.code}）订单；首单日期落在区间内即算新客，首单起 12 个月内全部订单计入首年成交。
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[10.5px] text-slate-600">
          首单区间 <b>{from} ~ {to}</b>
          {explicit ? '（按所选下单日期）' : '（未选下单日期，默认今年年初至今）'}
        </span>
      </div>

      <div className="mb-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <div className="flex min-w-0 flex-col gap-1 rounded-xl border bg-slate-50/70 px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
            <i className={cn('h-1.5 w-1.5 rounded-full', meta.dotOld)} />
            新客户数（首单在区间内）
          </div>
          <div className="flex flex-wrap items-baseline gap-1 text-[19px] font-bold leading-tight tracking-tight tabular-nums">
            {totals.customers} 家
            <span className="text-[10.5px] font-normal text-muted-foreground">
              首单 {totals.firstOrders} 单
            </span>
          </div>
          <div className="text-[10px] text-muted-foreground">
            区间内首单新客 · {meta.label}
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-1 rounded-xl border bg-slate-50/70 px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
            <i className={cn('h-1.5 w-1.5 rounded-full', meta.dotOld)} />
            首单成交额
          </div>
          <div className={cn('whitespace-nowrap text-[19px] font-bold leading-tight tracking-tight tabular-nums', meta.accentText)}>
            {formatMoney(totals.firstAmount, currency)}
          </div>
          <div className="text-[10px] text-muted-foreground">
            占首年成交 {formatPercent(firstShare)}
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-1 rounded-xl border bg-slate-50/70 px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
            <i className={cn('h-1.5 w-1.5 rounded-full', meta.dotOld)} />
            一年内追加
            <span className="font-normal text-slate-400">（{totals.followOrders} 单）</span>
          </div>
          <div className={cn('whitespace-nowrap text-[19px] font-bold leading-tight tracking-tight tabular-nums', meta.accentText)}>
            {formatMoney(totals.followAmount, currency)}
          </div>
          <div className="text-[10px] text-muted-foreground">首单后 12 个月内追加</div>
        </div>

        <div className={cn('flex min-w-0 flex-col gap-1 rounded-xl border px-3 py-2.5', meta.kpiAccent)}>
          <div className={cn('flex items-center gap-1.5 text-[11px] font-semibold', meta.accentText)}>
            <i className={cn('h-1.5 w-1.5 rounded-full', meta.scopeDot)} />
            首年成交合计
            <span className="font-normal text-slate-400">（{totals.totalOrders} 单）</span>
          </div>
          <div className={cn('whitespace-nowrap text-[19px] font-bold leading-tight tracking-tight tabular-nums', meta.accentText)}>
            {formatMoney(totals.totalAmount, currency)}
          </div>
          <div className={cn('h-1.5 overflow-hidden rounded-full', meta.track)}>
            <i
              className={cn('block h-full rounded-full', meta.progress)}
              style={{ width: `${Math.round((followShare ?? 0) * 100)}%` }}
            />
          </div>
          <div className="flex justify-between text-[9.5px] text-muted-foreground">
            <span>追加贡献</span>
            <span>{formatPercent(followShare)}</span>
          </div>
        </div>
      </div>

      <div className="overflow-x-auto rounded-lg border">
        <Table className="min-w-[980px]">
          <TableHeader>
            <TableRow>
              <TableHead>首单月份</TableHead>
              <TableHead className="text-right">新客数</TableHead>
              <TableHead className="text-right">首年订单</TableHead>
              <TableHead className="text-right">首单成交额</TableHead>
              <TableHead className="text-right">一年内追加</TableHead>
              <TableHead className="text-right">追加占比</TableHead>
              <TableHead
                className="text-right"
                title="按首单月份逐行统计：每个客户从自己首单日期起 12 个月内的全部订单（含首单）"
              >
                首年合计
              </TableHead>
              <TableHead
                className="text-right"
                title="该自然年首单的全部新客，其首年 12 个月内订单按年合并（含跨入下一自然年的部分）"
              >
                自然年合计
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {displayRows.map((row, index) => {
              const year = row.period_key.slice(0, 4)
              const yearTotal = yearTotals.get(year)
              const isFirstOfYear =
                index === 0 || displayRows[index - 1].period_key.slice(0, 4) !== year
              const rowTotal = totalAmount(row)
              const rowShare = share(followAmount(row), rowTotal)
              return (
                <TableRow key={row.period_key}>
                  <TableCell className="font-medium">{row.period_key}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.customer_count} 家</TableCell>
                  <TableCell className="text-right tabular-nums">{row.first_year_order_count} 单</TableCell>
                  <TableCell className="text-right">
                    {amountCell(firstAmount(row), currency)}
                  </TableCell>
                  <TableCell className="text-right">
                    {amountCell(followAmount(row), currency)}
                  </TableCell>
                  <TableCell className="text-right">
                    <span className="inline-flex min-w-[68px] items-center justify-end gap-1.5">
                      <span className={cn('inline-block h-1 w-[30px] overflow-hidden rounded-full', meta.miniTrack)}>
                        <i
                          className={cn('block h-full rounded-full', meta.miniBar)}
                          style={{ width: `${Math.round((rowShare ?? 0) * 100)}%` }}
                        />
                      </span>
                      <span className="tabular-nums">{formatPercent(rowShare)}</span>
                    </span>
                  </TableCell>
                  <TableCell className="text-right">
                    {amountCell(rowTotal, currency, 'font-semibold')}
                  </TableCell>
                  {isFirstOfYear && yearTotal && (
                    <TableCell
                      rowSpan={yearTotal.months}
                      className={cn('align-middle', meta.yearTotalCell)}
                      title={`${year} 年新客 ${yearTotal.customers} 家 / 首年共 ${yearTotal.orders} 单`}
                    >
                      <div className="whitespace-nowrap text-[10px] text-muted-foreground">
                        {year} 年 · {yearTotal.customers} 家 / {yearTotal.orders} 单
                      </div>
                      <div className={cn('whitespace-nowrap text-sm font-bold tabular-nums', meta.accentStrong)}>
                        {formatMoney(yearTotal.amount, currency)}
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-[10.5px] leading-relaxed text-muted-foreground">
        <span>
          首年成交中{' '}
          <b className={meta.accentStrong}>{formatPercent(followShare)}</b>{' '}
          来自首单后的追加复购
        </span>
        <span className="inline-flex items-center rounded-full bg-emerald-50 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-700">
          首年客户贡献 {formatMoney(totals.totalAmount, currency)}
        </span>
        <span className="text-slate-400">
          仅统计 {meta.label} · {meta.currencyName}（{meta.code}）订单，不折算合并
        </span>
      </div>
      <p className="mt-2 text-[11px] leading-5 text-muted-foreground">
        口径：客户首单日期落在区间内即算新客；首单取该业务线币种内全部未作废、当前账号可见订单中的最早下单日期；
        首年成交按「首单起 12 个月」窗口取数，不受上方日期筛选影响，作废订单不计；首单成交额含首单当天全部订单。
      </p>
    </section>
  )
}

function MonthStackChart({
  months,
  currency,
  selectedKey,
  onSelect,
}: {
  months: BusinessPerformanceCustomerCohortRow[]
  currency: LineCurrency
  selectedKey: string | null
  onSelect: (key: string) => void
}) {
  const meta = LINE_META[currency]
  const amountOf = (row: BusinessPerformanceCustomerCohortRow, kind: 'new' | 'old' | 'unbound') => {
    if (kind === 'new') return pickAmount(currency, row.new_amount_cny, row.new_amount_usd)
    if (kind === 'old') return pickAmount(currency, row.old_amount_cny, row.old_amount_usd)
    return pickAmount(currency, row.unbound_amount_cny, row.unbound_amount_usd)
  }
  const totals = months.map(
    (row) => amountOf(row, 'new') + amountOf(row, 'old') + amountOf(row, 'unbound'),
  )
  const max = Math.max(...totals, 1)
  const gridStyle = {
    gridTemplateColumns: `repeat(${Math.max(months.length, 1)}, minmax(0, 1fr))`,
  }
  return (
    <div className="min-w-0">
      <div className="relative h-40 border-b border-slate-200 bg-[linear-gradient(to_top,rgba(148,163,184,0.16)_1px,transparent_1px)] bg-[length:100%_25%]">
        <div className="absolute inset-0 grid items-end gap-1 px-1" style={gridStyle}>
          {months.map((row, index) => {
            const newAmount = amountOf(row, 'new')
            const oldAmount = amountOf(row, 'old')
            const unboundAmount = amountOf(row, 'unbound')
            const total = totals[index]
            const selected = row.period_key === selectedKey
            const tooltip = [
              row.period_label,
              `新客 ${row.new_customer_count} 家 / ${row.new_order_count} 单：${formatMoney(newAmount, currency)}`,
              `老客 ${row.old_customer_count} 家 / ${row.old_order_count} 单：${formatMoney(oldAmount, currency)}`,
              row.unbound_order_count > 0
                ? `未绑定客户 ${row.unbound_order_count} 单：${formatMoney(unboundAmount, currency)}`
                : null,
            ]
              .filter(Boolean)
              .join('\n')
            return (
              <button
                key={row.period_key}
                type="button"
                className={cn(
                  'flex h-full min-w-0 flex-col items-center justify-end gap-1 rounded-md px-0.5 pb-0.5 font-[inherit] transition-colors hover:bg-slate-100/70',
                  selected && meta.selectedBar,
                )}
                title={tooltip}
                aria-label={`${row.period_label}，点击查看当月构成`}
                onClick={() => onSelect(row.period_key)}
              >
                <span
                  className={cn(
                    'whitespace-nowrap text-[9px] leading-none tabular-nums',
                    total > 0 ? 'text-muted-foreground' : 'text-transparent',
                    selected && meta.accentStrong,
                  )}
                >
                  {total > 0 ? (total / 10000).toFixed(currency === 'USD' ? 2 : 1) : '0'}
                </span>
                <span className="flex h-[126px] w-full flex-col justify-end">
                  {unboundAmount > 0 && (
                    <span
                      className={cn('block w-[64%] min-w-[10px] max-w-[24px] self-center', meta.dotUnbound)}
                      style={{ height: `${(unboundAmount / max) * 100}%` }}
                    />
                  )}
                  {oldAmount > 0 && (
                    <span
                      className={cn('block w-[64%] min-w-[10px] max-w-[24px] self-center', meta.barOld)}
                      style={{ height: `${(oldAmount / max) * 100}%` }}
                    />
                  )}
                  {newAmount > 0 && (
                    <span
                      className={cn(
                        'block w-[64%] min-w-[10px] max-w-[24px] self-center rounded-t-[3px]',
                        meta.barNew,
                      )}
                      style={{ height: `${(newAmount / max) * 100}%` }}
                    />
                  )}
                  {total === 0 && <span className="mb-0.5 block h-1 w-1 self-center rounded-full bg-slate-300" />}
                </span>
              </button>
            )
          })}
        </div>
      </div>
      <div className="grid gap-1 px-1 pt-1.5" style={gridStyle}>
        {months.map((row) => (
          <span
            key={row.period_key}
            className={cn(
              'text-center text-[9.5px] leading-none text-muted-foreground',
              row.period_key === selectedKey && meta.xSelected,
            )}
          >
            {Number(row.period_key.slice(5))}月
          </span>
        ))}
      </div>
    </div>
  )
}

export function CustomerCohortDashboard({
  rows,
  newCustomerRows,
  newCustomerWindow,
  newCustomerWindowExplicit,
}: {
  rows: BusinessPerformanceCustomerCohortRow[]
  newCustomerRows: BusinessPerformanceNewCustomerFirstYearRow[]
  newCustomerWindow: { from: string; to: string }
  newCustomerWindowExplicit: boolean
}) {
  const [line, setLine] = useState<LineCurrency>('CNY')
  const [mode, setMode] = useState<'calendar' | 'rolling'>('calendar')
  const [panel, setPanel] = useState<'monthly' | 'annual' | 'tenure'>('monthly')
  const [showZeroMonths, setShowZeroMonths] = useState(false)
  const [selectedMonthKey, setSelectedMonthKey] = useState<string | null>(null)

  const meta = LINE_META[line]
  const lineRows = rows.filter((row) => rowCurrency(row) === line)
  const lineNewCustomerRows = newCustomerRows.filter((row) => rowCurrency(row) === line)
  const months = lineRows.filter((row) => row.section === 'month')
  const periods = lineRows
    .filter((row) => row.section === (mode === 'calendar' ? 'period_calendar' : 'period_rolling'))
    .slice()
    .reverse()
  const hasData = lineRows.some(
    (row) => row.new_order_count + row.old_order_count + row.unbound_order_count > 0,
  )
  const latest = periods[0] ?? null
  const unboundTotals = periods.reduce(
    (acc, row) => ({
      orders: acc.orders + row.unbound_order_count,
      amount: acc.amount + pickAmount(line, row.unbound_amount_cny, row.unbound_amount_usd),
    }),
    { orders: 0, amount: 0 },
  )

  const monthAmount = (
    row: BusinessPerformanceCustomerCohortRow,
    kind: 'new' | 'old' | 'unbound',
  ) => {
    if (kind === 'new') return pickAmount(line, row.new_amount_cny, row.new_amount_usd)
    if (kind === 'old') return pickAmount(line, row.old_amount_cny, row.old_amount_usd)
    return pickAmount(line, row.unbound_amount_cny, row.unbound_amount_usd)
  }
  const monthNewShare = (row: BusinessPerformanceCustomerCohortRow) => {
    const newAmt = monthAmount(row, 'new')
    const oldAmt = monthAmount(row, 'old')
    return share(newAmt, newAmt + oldAmt)
  }

  const nonZeroMonths = months.filter(
    (row) => monthAmount(row, 'new') + monthAmount(row, 'old') + monthAmount(row, 'unbound') > 0,
  )
  const selectedMonth =
    months.find((row) => row.period_key === selectedMonthKey && monthAmount(row, 'new') + monthAmount(row, 'old') > 0) ??
    nonZeroMonths[nonZeroMonths.length - 1] ??
    null
  const displayMonths = months
    .slice()
    .reverse()
    .filter(
      (row) =>
        showZeroMonths ||
        monthAmount(row, 'new') + monthAmount(row, 'old') + monthAmount(row, 'unbound') > 0,
    )

  const latestNewAmount = latest ? pickAmount(line, latest.new_amount_cny, latest.new_amount_usd) : 0
  const latestOldAmount = latest ? pickAmount(line, latest.old_amount_cny, latest.old_amount_usd) : 0
  const latestNewShare = share(latestNewAmount, latestNewAmount + latestOldAmount)
  const yearPill =
    mode === 'calendar'
      ? periods[0]?.period_label ?? '自然年'
      : '滚动 12 个月'

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3 px-0.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[17px] font-bold tracking-tight">新客户成交</h2>
            <span className="inline-flex h-[21px] items-center rounded-full bg-blue-50 px-2 text-[10.5px] font-semibold text-blue-700">
              {yearPill}
            </span>
            <span className="inline-flex h-[21px] items-center rounded-full bg-slate-100 px-2 text-[10.5px] font-semibold text-slate-600">
              当前筛选
            </span>
            <span className={cn('inline-flex h-[21px] items-center rounded-full border px-2 text-[10.5px] font-semibold', meta.chip)}>
              {meta.label} · {meta.currencyName}
            </span>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
            按客户首单日期区分新客 / 老客，成交额取订单总额原币；
            <b className="font-semibold text-foreground">1688 与外贸分开统计展示</b>，互不混排。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1" role="tablist" aria-label="业务线">
            <button
              type="button"
              role="tab"
              aria-selected={line === 'CNY'}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-bold transition-colors',
                line === 'CNY'
                  ? LINE_META.CNY.lineBtnActive
                  : 'border-transparent text-slate-600 hover:bg-white/70',
              )}
              onClick={() => setLine('CNY')}
            >
              <span className="h-2 w-2 rounded-full bg-orange-500" />
              1688
              <span className="text-[10px] font-medium opacity-75">人民币 CNY</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={line === 'USD'}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-bold transition-colors',
                line === 'USD'
                  ? LINE_META.USD.lineBtnActive
                  : 'border-transparent text-slate-600 hover:bg-white/70',
              )}
              onClick={() => setLine('USD')}
            >
              <span className="h-2 w-2 rounded-full bg-blue-500" />
              外贸
              <span className="text-[10px] font-medium opacity-75">美元 USD</span>
            </button>
          </div>
          <div className="inline-flex gap-0.5 rounded-lg border border-slate-200 bg-slate-100 p-0.5" role="tablist" aria-label="统计口径">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'calendar'}
              className={cn(
                'rounded-md px-2.5 py-1.5 text-[11.5px] font-semibold transition-colors',
                mode === 'calendar'
                  ? 'bg-white text-foreground shadow-sm'
                  : 'text-slate-600 hover:text-foreground',
              )}
              onClick={() => setMode('calendar')}
            >
              自然年
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'rolling'}
              className={cn(
                'rounded-md px-2.5 py-1.5 text-[11.5px] font-semibold transition-colors',
                mode === 'rolling'
                  ? 'bg-white text-foreground shadow-sm'
                  : 'text-slate-600 hover:text-foreground',
              )}
              onClick={() => setMode('rolling')}
            >
              滚动 12 个月
            </button>
          </div>
        </div>
      </div>

      <div className={cn('flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-xs', meta.scopeBar)}>
        <span className={cn('inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-bold', meta.scopeTag)}>
          <i className={cn('h-1.5 w-1.5 rounded-full', meta.scopeDot)} />
          {meta.label} · {meta.currencyName}
        </span>
        <span className="font-medium text-slate-800">
          当前只显示 {meta.label} 业务线（{meta.currencyName} {meta.code}）数据，金额只显示 {line === 'USD' ? '$' : '¥'}
        </span>
        <span className="ml-auto text-[10.5px] text-slate-500">
          新客数 / 订单数 / 金额均按业务线独立统计，沿用上方筛选条件
        </span>
      </div>

      <NewCustomerFirstYearBlock
        rows={lineNewCustomerRows}
        currency={line}
        window={newCustomerWindow}
        explicit={newCustomerWindowExplicit}
      />

      <section className="rounded-xl border bg-card p-4 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold">新老客成交总览</h3>
              <span className="inline-flex h-[21px] items-center rounded-full bg-slate-100 px-2 text-[10.5px] font-semibold text-muted-foreground">
                {latest?.period_label ?? yearPill}
              </span>
              <span className={cn('inline-flex h-[21px] items-center rounded-full border px-2 text-[10.5px] font-semibold', meta.chip)}>
                {meta.label} · {meta.currencyName}
              </span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              仅统计 {meta.label} 业务线（{meta.currencyName} {meta.code}）订单；最新期间新客与老客成交对比，点击下方柱子可查看该月新老客构成。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[10px] text-muted-foreground">
            <span className="flex items-center gap-1">
              <i className={cn('inline-block h-2 w-2 rounded-sm', meta.dotNew)} />
              新客
            </span>
            <span className="flex items-center gap-1">
              <i className={cn('inline-block h-2 w-2 rounded-sm', meta.dotOld)} />
              老客
            </span>
            <span className="flex items-center gap-1">
              <i className={cn('inline-block h-2 w-2 rounded-sm', meta.dotUnbound)} />
              未绑定客户
            </span>
          </div>
        </div>

        {!hasData ? (
          <div className="py-10 text-center text-sm text-muted-foreground">
            当前业务线在筛选条件下暂无成交数据
          </div>
        ) : (
          <>
            {latest && (
              <div className="mb-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                <div className="flex min-w-0 flex-col gap-1 rounded-xl border bg-slate-50/70 px-3 py-2.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
                    <i className={cn('h-1.5 w-1.5 rounded-full', meta.dotOld)} />
                    新客数 · {latest.period_label}
                  </div>
                  <div className="flex flex-wrap items-baseline gap-1 text-[19px] font-bold leading-tight tabular-nums">
                    {latest.new_customer_count} 家
                    <span className="text-[10.5px] font-normal text-muted-foreground">
                      首单 {latest.new_order_count} 单
                    </span>
                  </div>
                  <div className="text-[10px] text-muted-foreground">
                    首单落在本期内 · {meta.label}
                  </div>
                </div>
                <div className="flex min-w-0 flex-col gap-1 rounded-xl border bg-slate-50/70 px-3 py-2.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
                    <i className={cn('h-1.5 w-1.5 rounded-full', meta.dotOld)} />
                    新客成交额
                  </div>
                  <div className={cn('whitespace-nowrap text-[19px] font-bold leading-tight tracking-tight tabular-nums', meta.accentText)}>
                    {formatMoney(latestNewAmount, line)}
                  </div>
                  <div className="text-[10px] text-muted-foreground">
                    按订单总额{meta.currencyName}原币
                  </div>
                </div>
                <div className="flex min-w-0 flex-col gap-1 rounded-xl border bg-slate-50/70 px-3 py-2.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
                    <i className={cn('h-1.5 w-1.5 rounded-full', meta.dotOld)} />
                    老客成交额
                  </div>
                  <div className={cn('whitespace-nowrap text-[19px] font-bold leading-tight tracking-tight tabular-nums', latestOldAmount > 0 ? meta.accentText : 'text-slate-300')}>
                    {latestOldAmount > 0 ? formatMoney(latestOldAmount, line) : '—'}
                  </div>
                  <div className="text-[10px] text-muted-foreground">
                    {latestOldAmount > 0
                      ? `本期老客成交 · ${meta.label}`
                      : `本期无老客成交 · ${meta.label}`}
                  </div>
                </div>
                <div className="flex min-w-0 flex-col gap-1 rounded-xl border bg-slate-50/70 px-3 py-2.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
                    <i className={cn('h-1.5 w-1.5 rounded-full', meta.dotOld)} />
                    新客成交占比
                  </div>
                  <div className="text-[19px] font-bold leading-tight tabular-nums">
                    {formatPercent(latestNewShare)}
                  </div>
                  <div className="text-[10px] text-muted-foreground">
                    老客复购率{' '}
                    {formatPercent(share(latest.retained_customer_count, latest.prior_active_customer_count))}{' '}
                    · {meta.label}
                  </div>
                </div>
              </div>
            )}

            <div className="grid gap-3 lg:grid-cols-[minmax(0,1.55fr)_minmax(230px,0.8fr)]">
              <div className="min-w-0 rounded-xl border border-slate-200 bg-slate-50/60 px-3 pb-2 pt-2.5">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11.5px] font-semibold text-slate-700">
                    月度成交（新客 / 老客）
                  </span>
                  <span className="text-[10px] text-muted-foreground">
                    单位：{meta.unitShort} · {meta.currencyName}原币
                  </span>
                </div>
                <MonthStackChart
                  months={months}
                  currency={line}
                  selectedKey={selectedMonth?.period_key ?? null}
                  onSelect={(key) => setSelectedMonthKey(key)}
                />
              </div>

              <div className={cn('flex min-w-0 flex-col gap-2 rounded-xl border p-3', meta.detailCard)}>
                {selectedMonth ? (
                  <>
                    <div className="flex items-baseline justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-bold">{selectedMonth.period_label}</div>
                        <div className="text-lg font-bold tabular-nums tracking-tight">
                          {formatMoney(
                            monthAmount(selectedMonth, 'new') + monthAmount(selectedMonth, 'old'),
                            line,
                          )}
                        </div>
                        <div className="-mt-0.5 text-[10px] text-muted-foreground">
                          {meta.currencyName}原币（{meta.code}）
                        </div>
                      </div>
                      <span className={cn('inline-flex items-center whitespace-nowrap rounded-full border px-1.5 py-0.5 text-[9.5px] font-semibold', meta.badge)}>
                        新客占比 {formatPercent(monthNewShare(selectedMonth))}
                      </span>
                    </div>
                    <div className="flex flex-col gap-1.5 text-[11px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-muted-foreground">
                          <i className={cn('inline-block h-1.5 w-1.5 rounded-sm', meta.dotNew)} />
                          新客
                        </span>
                        <span className="text-right font-semibold tabular-nums">
                          {monthAmount(selectedMonth, 'new') > 0
                            ? formatMoney(monthAmount(selectedMonth, 'new'), line)
                            : '—'}
                          <small className="block text-[9.5px] font-normal text-muted-foreground">
                            {monthAmount(selectedMonth, 'new') > 0
                              ? `${selectedMonth.new_customer_count} 家 / ${selectedMonth.new_order_count} 单`
                              : '本月无新客成交'}
                          </small>
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-muted-foreground">
                          <i className={cn('inline-block h-1.5 w-1.5 rounded-sm', meta.dotOld)} />
                          老客
                        </span>
                        <span className="text-right font-semibold tabular-nums">
                          {monthAmount(selectedMonth, 'old') > 0
                            ? formatMoney(monthAmount(selectedMonth, 'old'), line)
                            : '—'}
                          <small className="block text-[9.5px] font-normal text-muted-foreground">
                            {monthAmount(selectedMonth, 'old') > 0
                              ? `${selectedMonth.old_customer_count} 家 / ${selectedMonth.old_order_count} 单`
                              : '本月无老客成交'}
                          </small>
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-muted-foreground">
                          <i className={cn('inline-block h-1.5 w-1.5 rounded-sm', meta.dotUnbound)} />
                          未绑定客户
                        </span>
                        <span className="text-right font-semibold tabular-nums">
                          {monthAmount(selectedMonth, 'unbound') > 0
                            ? formatMoney(monthAmount(selectedMonth, 'unbound'), line)
                            : '—'}
                          <small className="block text-[9.5px] font-normal text-muted-foreground">
                            {selectedMonth.unbound_order_count > 0
                              ? `${selectedMonth.unbound_order_count} 单`
                              : '本月无未绑定订单'}
                          </small>
                        </span>
                      </div>
                    </div>
                    <div className="mt-auto flex justify-between gap-2 border-t border-dashed border-slate-200 pt-1.5 text-[10px] text-muted-foreground">
                      <span>点击柱子切换月份</span>
                      <span>
                        {Number(selectedMonth.period_key.slice(5))} 月新客占{' '}
                        {formatPercent(monthNewShare(selectedMonth))}
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="flex h-full min-h-[140px] items-center justify-center text-center text-xs text-muted-foreground">
                    当前业务线暂无月度成交
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </section>

      <section className="rounded-xl border bg-card p-4 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold">明细数据</h3>
              <span className={cn('inline-flex h-[21px] items-center rounded-full border px-2 text-[10.5px] font-semibold', meta.chip)}>
                {meta.label} · {meta.currencyName}
              </span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              同一批数据按查看意图分页收纳；金额只显示当前业务线原币，默认只显示有成交月份。
            </p>
          </div>
          <div className="inline-flex flex-wrap gap-0.5 rounded-lg bg-slate-100 p-0.5" role="tablist" aria-label="明细类型">
            {(
              [
                { key: 'monthly', label: '月度明细' },
                { key: 'annual', label: '年度汇总' },
                { key: 'tenure', label: '客户年限结构' },
              ] as const
            ).map((item) => (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={panel === item.key}
                className={cn(
                  'rounded-md px-2.5 py-1.5 text-[11px] font-semibold transition-colors',
                  panel === item.key
                    ? 'bg-white text-foreground shadow-sm'
                    : 'text-slate-600 hover:text-foreground',
                )}
                onClick={() => setPanel(item.key)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        {panel === 'monthly' && (
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-muted-foreground">
                月度成交（新客 / 老客）· {meta.label}
              </span>
              <label className="inline-flex cursor-pointer select-none items-center gap-1.5 text-[10.5px] text-muted-foreground">
                <input
                  type="checkbox"
                  className="m-0 h-3.5 w-3.5 accent-current"
                  checked={showZeroMonths}
                  onChange={(event) => setShowZeroMonths(event.target.checked)}
                />
                显示全部 12 个月
              </label>
            </div>
            <div className="overflow-x-auto rounded-lg border">
              <Table className="min-w-[620px]">
                <TableHeader>
                  <TableRow>
                    <TableHead>月份</TableHead>
                    <TableHead className="text-right">新客数</TableHead>
                    <TableHead className="text-right">新客成交额</TableHead>
                    <TableHead className="text-right">老客成交额</TableHead>
                    <TableHead className="text-right">新客占比</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {displayMonths.map((row) => (
                    <TableRow key={row.period_key}>
                      <TableCell className="font-medium">{row.period_label}</TableCell>
                      <TableCell
                        className={cn(
                          'text-right tabular-nums',
                          row.new_customer_count === 0 && 'text-slate-300',
                        )}
                      >
                        {row.new_customer_count}
                      </TableCell>
                      <TableCell className="text-right">
                        {amountCell(monthAmount(row, 'new'), line)}
                      </TableCell>
                      <TableCell className="text-right">
                        {amountCell(monthAmount(row, 'old'), line)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatPercent(monthNewShare(row))}
                      </TableCell>
                    </TableRow>
                  ))}
                  {displayMonths.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                        当前业务线暂无可展示的月度成交
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          </div>
        )}

        {panel === 'annual' && (
          <div>
            <div className="overflow-x-auto rounded-lg border">
              <Table className="min-w-[760px]">
                <TableHeader>
                  <TableRow>
                    <TableHead>{mode === 'calendar' ? '年度' : '滚动区间'}</TableHead>
                    <TableHead className="text-right">新客数</TableHead>
                    <TableHead className="text-right">新客成交额</TableHead>
                    <TableHead className="text-right">老客成交额</TableHead>
                    <TableHead className="text-right">新客占比</TableHead>
                    <TableHead className="text-right">
                      上期客户留存率
                      <span className="ml-1 font-normal text-muted-foreground">（复购）</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {periods.map((row) => {
                    const newAmount = monthAmount(row, 'new')
                    const oldAmount = monthAmount(row, 'old')
                    return (
                      <TableRow key={row.period_key}>
                        <TableCell className="font-medium">{row.period_label}</TableCell>
                        <TableCell className="text-right tabular-nums">{row.new_customer_count}</TableCell>
                        <TableCell className="text-right">
                          {amountCell(newAmount, line)}
                        </TableCell>
                        <TableCell className="text-right">
                          {amountCell(oldAmount, line)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatPercent(monthNewShare(row))}
                        </TableCell>
                        <TableCell
                          className="text-right tabular-nums"
                          title={`上期在买 ${row.prior_active_customer_count} 家，本期复购 ${row.retained_customer_count} 家；本期在买 ${row.active_customer_count} 家`}
                        >
                          {formatPercent(share(row.retained_customer_count, row.prior_active_customer_count))}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                  {periods.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                        暂无符合条件的期间数据
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
            {unboundTotals.orders > 0 && (
              <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-[10.5px] leading-relaxed text-muted-foreground">
                另有未绑定客户的订单 <b>{unboundTotals.orders} 单</b>（{formatMoney(unboundTotals.amount, line)}），未计入新老客户分类。
              </div>
            )}
          </div>
        )}

        {panel === 'tenure' && (
          <div>
            <div className="overflow-x-auto rounded-lg border">
              <Table className="min-w-[640px]">
                <TableHeader>
                  <TableRow>
                    <TableHead>{mode === 'calendar' ? '年度' : '滚动区间'}</TableHead>
                    <TableHead className="text-right">首年内（≤12 个月）</TableHead>
                    <TableHead className="text-right">1–2 年</TableHead>
                    <TableHead className="text-right">2 年以上</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {periods.map((row) => (
                    <TableRow key={row.period_key}>
                      <TableCell className="font-medium">{row.period_label}</TableCell>
                      <TableCell className="text-right">
                        {amountCell(pickAmount(line, row.first_year_amount_cny, row.first_year_amount_usd), line)}
                      </TableCell>
                      <TableCell className="text-right">
                        {amountCell(pickAmount(line, row.one_two_year_amount_cny, row.one_two_year_amount_usd), line)}
                      </TableCell>
                      <TableCell className="text-right">
                        {amountCell(pickAmount(line, row.two_plus_year_amount_cny, row.two_plus_year_amount_usd), line)}
                      </TableCell>
                    </TableRow>
                  ))}
                  {periods.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={4} className="py-8 text-center text-muted-foreground">
                        暂无符合条件的期间数据
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
            <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-[10.5px] leading-relaxed text-muted-foreground">
              新客按客户首单日期判定，首单取该业务线币种内全部未作废、当前账号可见订单中的最早下单日期；年限按订单日期距首单日期的月数分档。当前仅展示所选业务线订单。
            </div>
          </div>
        )}
      </section>

      <details className="rounded-lg border bg-card [&_summary::-webkit-details-marker]:hidden">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-[11.5px] font-semibold text-slate-700">
          口径说明
          <span className="text-[10px] font-normal text-muted-foreground">展开</span>
        </summary>
        <div className="grid gap-1 border-t border-dashed px-3 py-2.5 text-[10.5px] leading-relaxed text-muted-foreground">
          <div>
            <b className="font-semibold text-slate-700">1688 / 外贸分开：</b>
            1688 仅统计人民币订单（CNY），外贸仅统计美元订单（USD）；新客数、订单数、成交额均在各自业务线内独立统计，不做汇率折算、不合并展示。同一客户若在两条业务线均有订单，将分别在各自业务线内判定新客与成交。
          </div>
          <div>
            <b className="font-semibold text-slate-700">新客判定：</b>
            客户首单日期落在区间内即算新客；首单取该业务线币种内全部未作废、当前账号可见订单中的最早下单日期，不受上方日期筛选影响。
          </div>
          <div>
            <b className="font-semibold text-slate-700">首年成交：</b>
            以每位客户自己首单日期起 12 个月为窗口，首单当天全部订单计入首单成交额；不同客户窗口独立，金额可能跨入下一自然年。
          </div>
          <div>
            <b className="font-semibold text-slate-700">自然年合计：</b>
            同一自然年内首单的全部新客，其 12 个月订单合计再按年相加（即该年各月「首年合计」之和），含跨入下一自然年的订单。
          </div>
          <div>
            <b className="font-semibold text-slate-700">成交额口径：</b>
            订单总额原币（CNY 人民币 / USD 美元），作废订单不计；未绑定客户单独统计，不计入新老客分类；仍遵循业务 / 渠道 / 产品分组 / 发货分类筛选与订单可见权限。
          </div>
        </div>
      </details>
    </section>
  )
}
