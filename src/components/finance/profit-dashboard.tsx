'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Eye, EyeOff } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { BusinessOrderProfitRow } from '@/lib/actions/business-order-profit'
import { ProfitExpenses } from '@/components/finance/profit-expenses'
import { ProfitRangeFilter } from '@/components/finance/profit-range-filter'
import { ProfitRowsTable } from '@/components/finance/profit-rows-table'
import {
  maskCountText,
  maskMoneyText,
  maskPercentText,
  ProfitPrivacyProvider,
  useProfitHidden,
} from '@/components/finance/profit-privacy'
import {
  expenseByShop,
  shopStatsFromRows,
  totalsFromExpenseEntries,
  type ProfitExpenseOverview,
  type ProfitExpenseYearBoard,
  type ShopStat,
} from '@/lib/profit-expenses'
import {
  filterProfitRowsByPeriods,
  profitExpenseByPeriod,
  profitPeriodsForRange,
  profitRangeLabel,
  profitYearOptions,
  summarizeProfitByMonth,
  type ProfitRange,
} from '@/lib/profit-range'

const CNY = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

function money(value: number) {
  return `¥${CNY.format(value)}`
}

// 汇总板块统一整数展示：不保留小数，四舍五入（负数按绝对值四舍五入后还原符号）。
const WHOLE = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 })

function roundHalfAway(value: number) {
  if (!Number.isFinite(value)) return 0
  return Math.sign(value) * Math.round(Math.abs(value))
}

function wholeMoney(value: number) {
  return `¥${WHOLE.format(roundHalfAway(value))}`
}

function wholePercent(value: number) {
  return `${roundHalfAway(value)}%`
}

function sharePercent(part: number, total: number) {
  if (!Number.isFinite(total) || total <= 0) return 0
  return Math.max(0, (part / total) * 100)
}

function percentText(value: number) {
  return `${value.toFixed(2)}%`
}

/** 利润率允许为负，不能像构成条宽度那样截断到 0。 */
function ratePercent(part: number, total: number) {
  if (!Number.isFinite(total) || total <= 0) return 0
  return (part / total) * 100
}

type GroupRow = {
  key: string
  label: string
  count: number
  received: number
  profit: number
  productReceived: number
  productCost: number
  /** 订单产品提成成本（全额，用于产品利润率）。 */
  productCommission: number
  /** 按实际归属人统计的产品提成：业务员实得 + 主管分成。 */
  attributedCommission: number
}

const DIMENSIONS: {
  label: string
  value: (row: BusinessOrderProfitRow) => string
  key: (row: BusinessOrderProfitRow) => string
}[] = [
  {
    label: '业务员',
    value: (row) => row.salesperson_name || '未分配',
    key: (row) => row.salesperson_name || '未分配',
  },
  {
    label: '店铺',
    value: (row) => row.shop_name || '未分配',
    key: (row) => row.shop_id ?? row.shop_name ?? '未分配',
  },
]

function emptyGroup(key: string, label: string): GroupRow {
  return {
    key,
    label,
    count: 0,
    received: 0,
    profit: 0,
    productReceived: 0,
    productCost: 0,
    productCommission: 0,
    attributedCommission: 0,
  }
}

function summarize(rows: BusinessOrderProfitRow[], dimension: (typeof DIMENSIONS)[number]): GroupRow[] {
  const groups = new Map<string, GroupRow>()
  const orderIdsByKey = new Map<string, Set<string>>()
  const bySalesperson = dimension.label === '业务员'
  for (const row of rows) {
    const label = dimension.value(row)
    const key = dimension.key(row)
    const group = groups.get(key) ?? emptyGroup(key, label)
    const orderIds = orderIdsByKey.get(key) ?? new Set<string>()
    if (!orderIds.has(row.order_id)) {
      orderIds.add(row.order_id)
      group.count += 1
    }
    orderIdsByKey.set(key, orderIds)
    group.received += row.received_amount
    group.profit += row.profit_amount
    group.productReceived += row.product_received_amount
    group.productCost += row.product_cost
    group.productCommission += row.product_commission_amount
    group.attributedCommission += bySalesperson
      ? row.salesperson_commission_amount
      : row.product_commission_amount
    groups.set(key, group)

    // 主管分成按实际归属主管单独累计，不改变订单业务员的订单数/利润。
    if (
      bySalesperson &&
      row.supervisor_commission_amount > 0 &&
      row.supervisor_commission_name
    ) {
      const supervisorKey = row.supervisor_commission_name
      const supervisorGroup =
        groups.get(supervisorKey) ?? emptyGroup(supervisorKey, row.supervisor_commission_name)
      supervisorGroup.attributedCommission += row.supervisor_commission_amount
      groups.set(supervisorKey, supervisorGroup)
    }
  }
  return [...groups.values()].sort((a, b) => b.profit - a.profit)
}

function RankBar({ value, max, hidden }: { value: number; max: number; hidden: boolean }) {
  const width = max > 0 ? Math.max(2, (value / max) * 100) : 0
  return (
    <span className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-muted sm:inline-block">
      <span
        className={
          hidden
            ? 'block h-full w-full rounded-full bg-muted-foreground/15'
            : 'block h-full rounded-full bg-emerald-500'
        }
        style={hidden ? undefined : { width: `${width}%` }}
      />
    </span>
  )
}

function GroupSummaryCard({
  summary,
  expenseByKey,
}: {
  summary: { label: string; rows: GroupRow[] }
  expenseByKey?: Map<string, number>
}) {
  const hidden = useProfitHidden()
  const maxProfit = summary.rows[0]?.profit ?? 0
  return (
    <section className="overflow-hidden rounded-xl border bg-card">
      <div className="border-b bg-muted/30 px-4 py-3 text-sm font-medium">按{summary.label}汇总</div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{summary.label}</TableHead>
            <TableHead className="text-right">订单数</TableHead>
            <TableHead className="text-right">实收</TableHead>
            <TableHead className="text-right" title="按实际归属人统计：业务员实得 + 主管分成">
              产品提成
            </TableHead>
            <TableHead className="text-right">订单利润</TableHead>
            <TableHead className="text-right">产品利润率</TableHead>
            <TableHead className="text-right">订单利润率</TableHead>
            {expenseByKey && <TableHead className="text-right">其他费用</TableHead>}
            {expenseByKey && <TableHead className="text-right">摊后净利</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {summary.rows.map((row, index) => {
            const expense = expenseByKey?.get(row.key) ?? 0
            const netProfit = row.profit - expense
            const productProfitRate =
              row.productReceived > 0
                ? Math.max(
                    0,
                    ((row.productReceived - row.productCost - row.productCommission) /
                      row.productReceived) *
                      100,
                  )
                : 0
            const orderProfitRate =
              row.received > 0 ? Math.max(0, (row.profit / row.received) * 100) : 0
            return (
              <TableRow key={row.key}>
                <TableCell>
                  <span className="flex items-center gap-2">
                    <span
                      className={
                        index === 0
                          ? 'inline-flex h-5 w-5 items-center justify-center rounded-md bg-primary/10 text-[11px] font-semibold text-primary'
                          : 'inline-flex h-5 w-5 items-center justify-center rounded-md bg-muted text-[11px] font-semibold text-muted-foreground'
                      }
                    >
                      {index + 1}
                    </span>
                    <span className="truncate">{row.label}</span>
                    <RankBar value={row.profit} max={maxProfit} hidden={hidden} />
                  </span>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {maskCountText(hidden, row.count)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {maskMoneyText(hidden, wholeMoney(row.received))}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {maskMoneyText(hidden, money(row.attributedCommission))}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {maskMoneyText(hidden, wholeMoney(row.profit))}
                </TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">
                  {maskPercentText(hidden, wholePercent(productProfitRate))}
                </TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">
                  {maskPercentText(hidden, wholePercent(orderProfitRate))}
                </TableCell>
                {expenseByKey && (
                  <TableCell className="text-right tabular-nums text-rose-600">
                    {expense > 0 ? maskMoneyText(hidden, wholeMoney(expense)) : '—'}
                  </TableCell>
                )}
                {expenseByKey && (
                  <TableCell
                    className={`text-right font-medium tabular-nums ${
                      netProfit >= 0 ? 'text-emerald-600' : 'text-rose-600'
                    }`}
                  >
                    {maskMoneyText(hidden, wholeMoney(netProfit))}
                  </TableCell>
                )}
              </TableRow>
            )
          })}
          {summary.rows.length === 0 && (
            <TableRow>
              <TableCell
                colSpan={expenseByKey ? 9 : 7}
                className="py-6 text-center text-muted-foreground"
              >
                暂无数据
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </section>
  )
}

interface ProfitDashboardProps {
  initialYear: string
  initialMonthCodes: string[]
  initialExpensePeriod: string
  initialRows: BusinessOrderProfitRow[]
  expenseBoard: ProfitExpenseYearBoard | null
  canManageExpenses: boolean
  currentMonthValue: string
  currentYear: string
}

function buildRange(year: string, monthCodes: string[]): ProfitRange {
  return {
    year,
    monthCodes,
    periods: profitPeriodsForRange(year, monthCodes),
    label: profitRangeLabel(year, monthCodes),
    isFullYear: monthCodes.length === 0,
  }
}

function rangeUrl(year: string, monthCodes: string[], expensePeriod?: string | null) {
  const params = new URLSearchParams({ year })
  if (monthCodes.length > 0 && monthCodes.length < 12) {
    params.set('months', monthCodes.join(','))
  }
  if (expensePeriod) params.set('expensePeriod', expensePeriod)
  return `/finance/profit?${params.toString()}`
}

export function ProfitDashboard({
  initialYear,
  initialMonthCodes,
  initialExpensePeriod,
  initialRows,
  expenseBoard,
  canManageExpenses,
  currentMonthValue,
  currentYear,
}: ProfitDashboardProps) {
  const router = useRouter()
  const serverKey = `${initialYear}|${initialMonthCodes.join(',')}|${initialExpensePeriod}`
  const [syncedKey, setSyncedKey] = useState(serverKey)
  const [year, setYear] = useState(initialYear)
  const [monthCodes, setMonthCodes] = useState(initialMonthCodes)
  const [expensePeriod, setExpensePeriod] = useState(initialExpensePeriod)
  // 每次进入页面默认先隐藏全部金额/比例/数量，点击右上角小眼睛后再显示。
  const [dataVisible, setDataVisible] = useState(false)
  const hidden = !dataVisible

  if (serverKey !== syncedKey) {
    setSyncedKey(serverKey)
    setYear(initialYear)
    setMonthCodes(initialMonthCodes)
    setExpensePeriod(initialExpensePeriod)
  }

  const range = useMemo(() => buildRange(year, monthCodes), [year, monthCodes])
  const rows = useMemo(
    () => filterProfitRowsByPeriods(initialRows, range.periods),
    [initialRows, range.periods],
  )
  const expensePeriodRows = useMemo(
    () => filterProfitRowsByPeriods(initialRows, [expensePeriod]),
    [initialRows, expensePeriod],
  )
  const expenseEntries = useMemo(() => {
    if (!expenseBoard) return []
    const allowed = new Set(range.periods)
    return expenseBoard.entries.filter((entry) => allowed.has(entry.period))
  }, [expenseBoard, range.periods])
  const expenseOverview = useMemo<ProfitExpenseOverview>(() => {
    if (!expenseBoard) {
      return { entries: [], locked: false, locked_at: null, shops: [], categories: [] }
    }
    const lock = expenseBoard.locks[expensePeriod]
    return {
      entries: expenseBoard.entries.filter((entry) => entry.period === expensePeriod),
      locked: lock?.locked ?? false,
      locked_at: lock?.locked_at ?? null,
      shops: expenseBoard.shops,
      categories: expenseBoard.categories,
    }
  }, [expenseBoard, expensePeriod])

  function handleRangeChange(nextYear: string, nextMonths: string[]) {
    if (nextYear !== year) {
      router.push(rangeUrl(nextYear, nextMonths))
      return
    }
    setMonthCodes(nextMonths)
    const nextRange = buildRange(nextYear, nextMonths)
    const nextExpensePeriod = nextRange.periods.includes(currentMonthValue)
      ? currentMonthValue
      : nextRange.periods[nextRange.periods.length - 1] ?? `${nextYear}-01`
    setExpensePeriod(nextExpensePeriod)
    window.history.replaceState(null, '', rangeUrl(nextYear, nextMonths))
  }

  function handleExpensePeriodChange(nextPeriod: string) {
    setExpensePeriod(nextPeriod)
    window.history.replaceState(null, '', rangeUrl(year, monthCodes, nextPeriod))
  }

  const expenseByPeriod = profitExpenseByPeriod(expenseEntries)
  const monthlySeries = summarizeProfitByMonth(rows, range.periods, expenseByPeriod)
  const maxAbsNetProfit = monthlySeries.reduce(
    (max, month) => Math.max(max, Math.abs(month.netProfit)),
    0,
  )

  const rangeParams = new URLSearchParams({ year: range.year })
  if (range.monthCodes.length > 0) {
    rangeParams.set('months', range.monthCodes.join(','))
  }
  const rangeQuery = rangeParams.toString()
  const exportHref = `/api/finance/profit/export/xlsx?${rangeQuery}`

  const shopStats: ShopStat[] = shopStatsFromRows(expensePeriodRows)
  const expenseTotals = totalsFromExpenseEntries(expenseEntries)
  const shopExpenseMap = expenseByShop(expenseEntries)

  const total = (key: keyof Pick<
    BusinessOrderProfitRow,
    'received_amount' | 'product_cost' | 'freight_cost' | 'product_commission_amount'
    | 'freight_commission_amount' | 'commission_amount' | 'fee_amount' | 'profit_amount'
  >) => rows.reduce((sum, row) => sum + row[key], 0)

  const received = total('received_amount')
  const productCost = total('product_cost')
  const freightCost = total('freight_cost')
  const productCommission = total('product_commission_amount')
  const freightCommission = total('freight_commission_amount')
  const commission = productCommission + freightCommission
  const fee = total('fee_amount')
  const profit = total('profit_amount')
  const expenseTotal = expenseTotals.total
  const netProfit = profit - expenseTotal
  const deduction = productCost + freightCost + commission + fee + expenseTotal
  const costTotal = productCost + freightCost

  const profitRate = ratePercent(netProfit, received)
  const grossProfitRate = ratePercent(profit, received)
  const segments = [
    { label: '产品成本', value: productCost, color: 'bg-indigo-500' },
    { label: '运费成本', value: freightCost, color: 'bg-sky-500' },
    { label: '产品提成', value: productCommission, color: 'bg-amber-500' },
    { label: '运费提成', value: freightCommission, color: 'bg-orange-400' },
    { label: '手续费', value: fee, color: 'bg-slate-400' },
    ...(canManageExpenses
      ? [{ label: '其他费用', value: expenseTotal, color: 'bg-rose-400' }]
      : []),
    {
      label: canManageExpenses ? '摊后净利' : '净利润',
      value: netProfit,
      color: 'bg-emerald-500',
    },
  ]

  const groupSummaries = DIMENSIONS.map((dimension) => ({
    label: dimension.label,
    rows: summarize(rows, dimension),
  }))
  const topShop = groupSummaries[1]?.rows[0]
  const topSalesperson = groupSummaries[0]?.rows[0]
  const shopShare = topShop ? sharePercent(topShop.profit, profit) : 0
  const salespersonShare = topSalesperson ? sharePercent(topSalesperson.profit, profit) : 0
  const netLabel = canManageExpenses ? '摊后净利' : '净利润'

  return (
    <ProfitPrivacyProvider hidden={hidden}>
      <div className="space-y-4">
        <section className="relative rounded-xl border bg-card p-5 pr-16 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
          <button
            type="button"
            onClick={() => setDataVisible((visible) => !visible)}
            aria-label={dataVisible ? '隐藏数据' : '显示数据'}
            aria-pressed={dataVisible}
            title={dataVisible ? '点击隐藏数据' : '点击显示数据'}
            className="absolute right-4 top-4 inline-flex h-9 w-9 items-center justify-center rounded-full border bg-background text-slate-600 shadow-sm transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {dataVisible ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
          </button>
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-full bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">
                利润分析
              </div>
              <Link
                href="/finance/profit/customers"
                className="inline-flex items-center rounded-full border bg-background px-2.5 py-1 text-xs text-primary transition-colors hover:border-primary/40 hover:bg-primary/5"
              >
                客户利润分析 →
              </Link>
              <Link
                href="/finance/profit/products"
                className="inline-flex items-center rounded-full border bg-background px-2.5 py-1 text-xs text-primary transition-colors hover:border-primary/40 hover:bg-primary/5"
              >
                产品品类利润 →
              </Link>
            </div>
            <div>
              <h1 className="text-2xl font-semibold tracking-tight">利润核算</h1>
              <p className="mt-1 max-w-3xl text-sm leading-6 text-muted-foreground">
                按已完成成本结清与提成结清（确认状态）的商品行独立纳入；同一订单的现货与定制商品行可分别结清、分别进入利润核算。
                订单级实收、运费、手续费与运费提成按各商品行实收权重分摊，金额按结清汇率统一折算为人民币，归属月份取该商品行两者较晚确认的月份。
                支持按全年或任意月份区间汇总，默认展示本年全年；其他运费、人工工资和其他费用仍按月录入，可直归店铺、分摊到多个店铺或归属公司，形成摊后净利。
              </p>
            </div>
          </div>
        </section>

        <ProfitRangeFilter
          year={range.year}
          monthCodes={range.monthCodes}
          yearOptions={profitYearOptions(currentYear, range.year)}
          onRangeChange={handleRangeChange}
        />

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Card className="border-primary/25 bg-primary/[0.04]">
            <CardContent className="p-4">
              <div className="flex items-center gap-2 text-sm text-primary">
                {netLabel}
                <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium">
                  {canManageExpenses ? '扣除月度费用' : '双结清商品行'}
                </span>
              </div>
              <div className="mt-1 text-xl font-semibold tabular-nums text-primary">
                {maskMoneyText(hidden, money(netProfit))}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
                  净利率 {maskPercentText(hidden, percentText(profitRate))}
                </span>
                <span>
                  订单利润 {maskMoneyText(hidden, money(profit))}（
                  {maskPercentText(hidden, percentText(grossProfitRate))}）
                </span>
                {canManageExpenses && (
                  <span>其他费用 {maskMoneyText(hidden, money(expenseTotal))}</span>
                )}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="text-sm text-muted-foreground">实收总额</div>
              <div className="mt-1 text-xl font-semibold tabular-nums">
                {maskMoneyText(hidden, money(received))}
              </div>
              <div className="mt-1 text-xs text-muted-foreground">所选范围 · 含客户转账分摊 · 按结清汇率折算</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="text-sm text-muted-foreground">商品与运费成本</div>
              <div className="mt-1 text-xl font-semibold tabular-nums">
                {maskMoneyText(hidden, money(costTotal))}
              </div>
              <div className="mt-1 text-xs text-muted-foreground">
                产品成本 {maskMoneyText(hidden, money(productCost))} · 运费{' '}
                {maskMoneyText(hidden, money(freightCost))}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="text-sm text-muted-foreground">提成与手续费</div>
              <div className="mt-1 text-xl font-semibold tabular-nums">
                {maskMoneyText(hidden, money(commission + fee))}
              </div>
              <div className="mt-1 text-xs text-muted-foreground">
                产品提成 {maskMoneyText(hidden, money(productCommission))} · 运费提成{' '}
                {maskMoneyText(hidden, money(freightCommission))} · 手续费{' '}
                {maskMoneyText(hidden, money(fee))}
              </div>
            </CardContent>
          </Card>
        </div>

        <div className="grid gap-4 xl:grid-cols-[1.55fr_1fr]">
          <section className="rounded-xl border bg-card">
            <div className="flex items-center justify-between border-b px-5 py-3">
              <h2 className="text-sm font-medium">利润构成</h2>
              <span className="text-xs text-muted-foreground">占实收比例 · {range.label}</span>
            </div>
            <div className="space-y-4 p-5">
              <div className="relative flex h-8 overflow-hidden rounded-lg bg-muted/40">
                {hidden ? (
                  <div
                    className="flex h-full w-full items-center justify-center text-xs font-medium tracking-wide text-muted-foreground"
                    style={{
                      backgroundImage:
                        'repeating-linear-gradient(135deg, #eef2f7 0, #eef2f7 10px, #e5eaf2 10px, #e5eaf2 20px)',
                    }}
                  >
                    数据已隐藏
                  </div>
                ) : (
                  segments.map((segment) => (
                    <div
                      key={segment.label}
                      className={`${segment.color} h-full`}
                      style={{ width: `${sharePercent(segment.value, received)}%` }}
                      title={`${segment.label} ${money(segment.value)}`}
                    />
                  ))
                )}
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {segments.map((segment) => (
                  <div key={segment.label} className="flex items-center gap-2 text-sm">
                    <span className={`h-2.5 w-2.5 rounded-sm ${segment.color}`} />
                    <span className="text-muted-foreground">{segment.label}</span>
                    <span className="ml-auto tabular-nums">
                      {maskMoneyText(hidden, money(segment.value))}
                    </span>
                    <span className="w-14 text-right tabular-nums text-muted-foreground">
                      {maskPercentText(hidden, percentText(ratePercent(segment.value, received)))}
                    </span>
                  </div>
                ))}
              </div>
              <div className="rounded-lg border border-dashed bg-muted/20 px-4 py-3 text-sm tabular-nums text-muted-foreground">
                实收 {maskMoneyText(hidden, money(received))} − 商品与运费成本{' '}
                {maskMoneyText(hidden, money(costTotal))} − 提成{' '}
                {maskMoneyText(hidden, money(commission))} − 手续费 {maskMoneyText(hidden, money(fee))} ={' '}
                {canManageExpenses ? (
                  <>
                    订单利润 {maskMoneyText(hidden, money(profit))}；再减月度其他费用{' '}
                    {maskMoneyText(hidden, money(expenseTotal))} ={' '}
                    <b className="text-emerald-600">
                      摊后净利 {maskMoneyText(hidden, money(netProfit))}
                    </b>
                  </>
                ) : (
                  <b className="text-emerald-600">
                    净利润 {maskMoneyText(hidden, money(profit))}
                  </b>
                )}
              </div>
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer text-primary">计算口径与数据来源</summary>
                <div className="mt-2 space-y-1 leading-6">
                  <p>① 纳入范围：订单未作废，且商品行已完成成本结清和提成结清（确认状态）；美元订单还需已填写结清汇率。同一订单逐商品行判断，未双结清的商品行不进入核算。</p>
                  <p>② 归属月份：逐商品行取成本结清月份与提成结清月份中较晚的一个。</p>
                  <p>③ 实收：订单产品实收与运费实收合计按各商品行实收权重（静态产品实收/行金额 + 有效产品行分摊）分摊；订单实收 =（订单销售金额 + 有效客户转账分摊）× 结清汇率。</p>
                  <p>④ 产品成本：该商品行结清单价 × 数量；运费成本、运费提成与手续费按商品行实收权重分摊。</p>
                  <p>⑤ 产品提成：优先取提成结清时锁定的产品提成快照（按订单结清汇率折算）；历史空快照行按商品行覆盖提点或业务提成规则回退计算（业务员不提成/固定提点/整批分摊以结清快照为准）。主管按 split 模式分成的部分，明细与导出拆分列示为「产品提成（业务员）」和「主管分成」，按业务员汇总时按实际归属人计入（业务员实得计入本人、主管分成计入主管）；整体产品提成成本与订单利润仍按全额扣减。运费提成：(订单运费实收 − 运费成本) × 运费提成率（有结清快照时优先快照），再按商品行权重分摊。</p>
                  <p>⑥ 手续费：优先取订单录入的手续费，未填时取利润页手工维护值，均按汇率折算后按商品行权重分摊。</p>
                  <p>⑦ 其他费用：按月录入的其他运费、人工工资和其他费用，可直归店铺、分摊到多个店铺或归属公司；公司费用不摊入店铺，全额从总利润扣减；订单明细仍保留分摊前利润。</p>
                </div>
              </details>
            </div>
          </section>

          <section className="rounded-xl border bg-card p-5">
            <h2 className="text-sm font-medium">区间看点</h2>
            <div className="mt-3 space-y-4 text-sm">
              <div>
                <div className="text-xs font-medium text-muted-foreground">订单利润集中度</div>
                <p className="mt-1 leading-6">
                  {topShop ? (
                    <>
                      <span className="font-medium text-primary">{topShop.label}</span> 贡献{' '}
                      {maskPercentText(hidden, percentText(shopShare))} 的订单利润
                      {topSalesperson ? (
                        <>
                          ；<span className="font-medium text-primary">{topSalesperson.label}</span> 贡献{' '}
                          {maskPercentText(hidden, percentText(salespersonShare))}。
                        </>
                      ) : '。'}
                    </>
                  ) : '所选范围暂无已双结清商品行。'}
                </p>
              </div>
              {canManageExpenses && (
                <div>
                  <div className="text-xs font-medium text-muted-foreground">费用影响</div>
                  <p className="mt-1 leading-6">
                    {range.label}其他费用 {maskMoneyText(hidden, money(expenseTotal))}，占实收{' '}
                    {maskPercentText(hidden, percentText(sharePercent(expenseTotal, received)))}；扣除后净利率{' '}
                    {maskPercentText(hidden, percentText(profitRate))}。
                    {expenseTotals.company > 0.005 && (
                      <> 其中公司承担 {maskMoneyText(hidden, money(expenseTotals.company))}。</>
                    )}
                    {expenseTotals.unallocated > 0.005 && (
                      <> 另有 {maskMoneyText(hidden, money(expenseTotals.unallocated))} 未分摊到店铺。</>
                    )}
                  </p>
                </div>
              )}
              <div>
                <div className="text-xs font-medium text-muted-foreground">成本占比</div>
                <p className="mt-1 leading-6">
                  产品成本占实收 {maskPercentText(hidden, percentText(sharePercent(productCost, received)))}，总扣减
                  {canManageExpenses ? '（含其他费用）' : ''}占实收{' '}
                  {maskPercentText(hidden, percentText(sharePercent(deduction, received)))}，剩余净利率{' '}
                  {maskPercentText(hidden, percentText(profitRate))}。
                </p>
              </div>
              <div>
                <div className="text-xs font-medium text-muted-foreground">提示</div>
                <p className="mt-1 leading-6 text-muted-foreground">
                  本页逐商品行统计已双结清记录；未结清或美元订单缺结清汇率的商品行不纳入，避免利润因未确认成本而虚高。
                </p>
              </div>
            </div>
          </section>
        </div>

        <section className="overflow-hidden rounded-xl border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3">
            <h2 className="text-sm font-medium">月度趋势</h2>
            <span className="text-xs text-muted-foreground">
              {range.isFullYear ? '全年各月' : '所选月份'} · 含无订单月份 · {netLabel} = 订单利润{canManageExpenses ? ' − 其他费用' : ''}
            </span>
          </div>
          <Table className="min-w-[860px]">
            <TableHeader>
              <TableRow>
                <TableHead>月份</TableHead>
                <TableHead className="text-right">订单数</TableHead>
                <TableHead className="text-right">实收</TableHead>
                <TableHead className="text-right">订单利润</TableHead>
                {canManageExpenses && <TableHead className="text-right">其他费用</TableHead>}
                <TableHead className="text-right">{netLabel}</TableHead>
                <TableHead className="text-right">净利率</TableHead>
                <TableHead className="w-28">趋势</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {monthlySeries.map((month) => {
                const barWidth =
                  maxAbsNetProfit > 0
                    ? Math.max(2, (Math.abs(month.netProfit) / maxAbsNetProfit) * 100)
                    : 0
                return (
                  <TableRow key={month.period}>
                    <TableCell className="font-medium">{month.label}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {maskCountText(hidden, month.orderCount)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {maskMoneyText(hidden, money(month.received))}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {maskMoneyText(hidden, money(month.profit))}
                    </TableCell>
                    {canManageExpenses && (
                      <TableCell className="text-right tabular-nums text-rose-600">
                        {month.expense > 0 ? maskMoneyText(hidden, money(month.expense)) : '—'}
                      </TableCell>
                    )}
                    <TableCell
                      className={`text-right font-medium tabular-nums ${
                        month.netProfit >= 0 ? 'text-emerald-600' : 'text-rose-600'
                      }`}
                    >
                      {maskMoneyText(hidden, money(month.netProfit))}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">
                      {month.netMargin === null
                        ? '—'
                        : maskPercentText(hidden, percentText(month.netMargin * 100))}
                    </TableCell>
                    <TableCell>
                      <span className="flex h-2 items-center overflow-hidden rounded-full bg-muted/50">
                        <span
                          className={`h-full rounded-full ${
                            hidden
                              ? 'w-full bg-muted-foreground/15'
                              : month.netProfit >= 0
                                ? 'bg-emerald-500'
                                : 'bg-rose-500'
                          }`}
                          style={hidden ? undefined : { width: `${barWidth}%` }}
                        />
                      </span>
                    </TableCell>
                  </TableRow>
                )
              })}
              <TableRow className="bg-muted/30 font-medium">
                <TableCell>合计</TableCell>
                <TableCell className="text-right tabular-nums">
                  {maskCountText(
                    hidden,
                    monthlySeries.reduce((sum, month) => sum + month.orderCount, 0),
                  )}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {maskMoneyText(hidden, money(received))}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {maskMoneyText(hidden, money(profit))}
                </TableCell>
                {canManageExpenses && (
                  <TableCell className="text-right tabular-nums text-rose-600">
                    {expenseTotal > 0 ? maskMoneyText(hidden, money(expenseTotal)) : '—'}
                  </TableCell>
                )}
                <TableCell
                  className={`text-right tabular-nums ${
                    netProfit >= 0 ? 'text-emerald-600' : 'text-rose-600'
                  }`}
                >
                  {maskMoneyText(hidden, money(netProfit))}
                </TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">
                  {received > 0 ? maskPercentText(hidden, percentText(profitRate)) : '—'}
                </TableCell>
                <TableCell />
              </TableRow>
            </TableBody>
          </Table>
        </section>

        <div className="grid gap-4 xl:grid-cols-2">
          {groupSummaries.map((summary) => (
            <GroupSummaryCard
              key={summary.label}
              summary={summary}
              expenseByKey={summary.label === '店铺' && canManageExpenses ? shopExpenseMap : undefined}
            />
          ))}
        </div>

        {canManageExpenses && (
          <ProfitExpenses
            key={expensePeriod}
            period={expensePeriod}
            periodOptions={profitPeriodsForRange(range.year, [])}
            rangeQuery={rangeQuery}
            overview={expenseOverview}
            stats={shopStats}
            onPeriodChange={handleExpensePeriodChange}
          />
        )}

        <ProfitRowsTable
          rows={rows}
          rangeLabel={profitRangeLabel(range.year, range.monthCodes)}
          exportHref={exportHref}
        />
      </div>
    </ProfitPrivacyProvider>
  )
}
