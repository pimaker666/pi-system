import Link from 'next/link'
import { Download } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import {
  getBusinessOrderProfitRows,
  type BusinessOrderProfitRow,
} from '@/lib/actions/business-order-profit'
import { getBusinessDateKey } from '@/lib/business-orders'
import { requireFinancePage } from '@/lib/auth'

function currentMonth() {
  return getBusinessDateKey().slice(0, 7)
}

const CNY = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

function money(value: number) {
  return `¥${CNY.format(value)}`
}

function sharePercent(part: number, total: number) {
  if (!Number.isFinite(total) || total <= 0) return 0
  return Math.max(0, (part / total) * 100)
}

function percentText(value: number) {
  return `${value.toFixed(2)}%`
}

type GroupRow = { label: string; count: number; received: number; profit: number }

const DIMENSIONS: { label: string; value: (row: BusinessOrderProfitRow) => string }[] = [
  { label: '业务员', value: (row) => row.salesperson_name || '未分配' },
  { label: '店铺', value: (row) => row.shop_name || '未分配' },
]

function summarize(rows: BusinessOrderProfitRow[], dimension: (typeof DIMENSIONS)[number]): GroupRow[] {
  const groups = new Map<string, GroupRow>()
  for (const row of rows) {
    const label = dimension.value(row)
    const group = groups.get(label) ?? { label, count: 0, received: 0, profit: 0 }
    group.count += 1
    group.received += row.received_amount
    group.profit += row.profit_amount
    groups.set(label, group)
  }
  return [...groups.values()].sort((a, b) => b.profit - a.profit)
}

function RankBar({ value, max }: { value: number; max: number }) {
  const width = max > 0 ? Math.max(2, (value / max) * 100) : 0
  return (
    <span className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-muted sm:inline-block">
      <span className="block h-full rounded-full bg-emerald-500" style={{ width: `${width}%` }} />
    </span>
  )
}

function GroupSummaryCard({ summary }: { summary: { label: string; rows: GroupRow[] } }) {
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
            <TableHead className="text-right">利润</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {summary.rows.map((row, index) => (
            <TableRow key={row.label}>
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
                  <RankBar value={row.profit} max={maxProfit} />
                </span>
              </TableCell>
              <TableCell className="text-right tabular-nums">{row.count}</TableCell>
              <TableCell className="text-right tabular-nums">{money(row.received)}</TableCell>
              <TableCell className="text-right font-medium tabular-nums text-emerald-600">{money(row.profit)}</TableCell>
            </TableRow>
          ))}
          {summary.rows.length === 0 && (
            <TableRow>
              <TableCell colSpan={4} className="py-6 text-center text-muted-foreground">暂无数据</TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </section>
  )
}

export default async function FinanceProfitPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  await requireFinancePage('profit')
  const raw = await searchParams
  const periodValue = Array.isArray(raw.period) ? raw.period[0] : raw.period
  const period = /^\d{4}-\d{2}$/.test(periodValue ?? '') ? periodValue! : currentMonth()
  const rows = await getBusinessOrderProfitRows({ period })
  const exportHref = `/api/finance/profit/export/xlsx?period=${encodeURIComponent(period)}`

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
  const deduction = productCost + freightCost + commission + fee
  const costTotal = productCost + freightCost

  const profitRate = sharePercent(profit, received)
  const segments = [
    { label: '产品成本', value: productCost, color: 'bg-indigo-500' },
    { label: '运费成本', value: freightCost, color: 'bg-sky-500' },
    { label: '产品提成', value: productCommission, color: 'bg-amber-500' },
    { label: '运费提成', value: freightCommission, color: 'bg-orange-400' },
    { label: '手续费', value: fee, color: 'bg-slate-400' },
    { label: '净利润', value: profit, color: 'bg-emerald-500' },
  ]

  const groupSummaries = DIMENSIONS.map((dimension) => ({
    label: dimension.label,
    rows: summarize(rows, dimension),
  }))
  const topShop = groupSummaries[1]?.rows[0]
  const topSalesperson = groupSummaries[0]?.rows[0]
  const shopShare = topShop ? sharePercent(topShop.profit, profit) : 0
  const salespersonShare = topSalesperson ? sharePercent(topSalesperson.profit, profit) : 0

  return (
    <div className="space-y-4">
      <section className="rounded-xl border bg-card p-5 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
        <div className="min-w-0 space-y-2">
          <div className="inline-flex rounded-full bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">
            利润分析
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">利润核算</h1>
            <p className="mt-1 max-w-3xl text-sm leading-6 text-muted-foreground">
              仅纳入产品成本与提成均已结清的订单；金额按结清汇率统一折算为人民币，归属月份取两者最后确认的月份。
            </p>
          </div>
        </div>
      </section>

      <form className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
        <div className="space-y-1.5">
          <label className="text-sm font-medium" htmlFor="period">归属月份</label>
          <Input id="period" name="period" type="month" defaultValue={period} />
        </div>
        <Button type="submit">筛选</Button>
        <Button asChild type="button" variant="outline"><Link href="/finance/profit">本月</Link></Button>
      </form>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Card className="border-primary/25 bg-primary/[0.04]">
          <CardContent className="p-4">
            <div className="flex items-center gap-2 text-sm text-primary">
              净利润
              <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium">双结清订单</span>
            </div>
            <div className="mt-1 text-xl font-semibold tabular-nums text-primary">{money(profit)}</div>
            <div className="mt-1 flex items-center gap-2 text-sm text-muted-foreground">
              <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
                利润率 {percentText(profitRate)}
              </span>
              <span>共 {rows.length} 单</span>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="text-sm text-muted-foreground">实收总额</div>
            <div className="mt-1 text-xl font-semibold tabular-nums">{money(received)}</div>
            <div className="mt-1 text-xs text-muted-foreground">含客户转账分摊 · 按结清汇率折算</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="text-sm text-muted-foreground">商品与运费成本</div>
            <div className="mt-1 text-xl font-semibold tabular-nums">{money(costTotal)}</div>
            <div className="mt-1 text-xs text-muted-foreground">
              产品成本 {money(productCost)} · 运费 {money(freightCost)}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="text-sm text-muted-foreground">提成与手续费</div>
            <div className="mt-1 text-xl font-semibold tabular-nums">{money(commission + fee)}</div>
            <div className="mt-1 text-xs text-muted-foreground">
              产品提成 {money(productCommission)} · 运费提成 {money(freightCommission)} · 手续费 {money(fee)}
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.55fr_1fr]">
        <section className="rounded-xl border bg-card">
          <div className="flex items-center justify-between border-b px-5 py-3">
            <h2 className="text-sm font-medium">利润构成</h2>
            <span className="text-xs text-muted-foreground">占实收比例</span>
          </div>
          <div className="space-y-4 p-5">
            <div className="flex h-8 overflow-hidden rounded-lg bg-muted/40">
              {segments.map((segment) => (
                <div
                  key={segment.label}
                  className={`${segment.color} h-full`}
                  style={{ width: `${sharePercent(segment.value, received)}%` }}
                  title={`${segment.label} ${money(segment.value)}`}
                />
              ))}
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {segments.map((segment) => (
                <div key={segment.label} className="flex items-center gap-2 text-sm">
                  <span className={`h-2.5 w-2.5 rounded-sm ${segment.color}`} />
                  <span className="text-muted-foreground">{segment.label}</span>
                  <span className="ml-auto tabular-nums">{money(segment.value)}</span>
                  <span className="w-14 text-right tabular-nums text-muted-foreground">
                    {percentText(sharePercent(segment.value, received))}
                  </span>
                </div>
              ))}
            </div>
            <div className="rounded-lg border border-dashed bg-muted/20 px-4 py-3 text-sm tabular-nums text-muted-foreground">
              实收 {money(received)} − 商品与运费成本 {money(costTotal)} − 提成 {money(commission)} − 手续费 {money(fee)} ={' '}
              <b className="text-emerald-600">净利润 {money(profit)}</b>
            </div>
            <details className="text-xs text-muted-foreground">
              <summary className="cursor-pointer text-primary">计算口径与数据来源</summary>
              <div className="mt-2 space-y-1 leading-6">
                <p>① 纳入范围：订单未作废，且每个商品行都已完成成本结清和提成结清（确认状态）；美元订单还需已填写结清汇率。</p>
                <p>② 归属月份：取成本结清月份与提成结清月份中较晚的一个。</p>
                <p>③ 实收：（订单销售金额 + 有效客户转账分摊）× 结清汇率；运费实收同理。</p>
                <p>④ 产品成本：Σ(结清单价 × 数量)；运费成本、运费提成率取订单成本页填写值。</p>
                <p>⑤ 产品提成：商品行实收 × 提成率；运费提成：(运费实收 − 运费成本) × 运费提成率。</p>
                <p>⑥ 手续费：优先取订单录入的手续费，未填时取利润页手工维护值，均按汇率折算。</p>
              </div>
            </details>
          </div>
        </section>

        <section className="rounded-xl border bg-card p-5">
          <h2 className="text-sm font-medium">本期看点</h2>
          <div className="mt-3 space-y-4 text-sm">
            <div>
              <div className="text-xs font-medium text-muted-foreground">利润集中度</div>
              <p className="mt-1 leading-6">
                {topShop ? (
                  <>
                    <span className="font-medium text-primary">{topShop.label}</span> 贡献 {percentText(shopShare)} 的利润
                    {topSalesperson ? (
                      <>
                        ；<span className="font-medium text-primary">{topSalesperson.label}</span> 贡献 {percentText(salespersonShare)}。
                      </>
                    ) : '。'}
                  </>
                ) : '本期暂无已结清订单。'}
              </p>
            </div>
            <div>
              <div className="text-xs font-medium text-muted-foreground">成本占比</div>
              <p className="mt-1 leading-6">
                产品成本占实收 {percentText(sharePercent(productCost, received))}，总扣减占实收 {percentText(sharePercent(deduction, received))}，剩余利润率 {percentText(profitRate)}。
              </p>
            </div>
            <div>
              <div className="text-xs font-medium text-muted-foreground">提示</div>
              <p className="mt-1 leading-6 text-muted-foreground">
                本页仅统计已双结清订单；未结清或美元订单缺结清汇率的订单不纳入，避免利润因未确认成本而虚高。
              </p>
            </div>
          </div>
        </section>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        {groupSummaries.map((summary) => (
          <GroupSummaryCard key={summary.label} summary={summary} />
        ))}
      </div>

      <section className="overflow-hidden rounded-xl border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3">
          <h2 className="text-sm font-medium">双结清订单明细</h2>
          <div className="flex items-center gap-3">
            <span className="text-xs text-muted-foreground">共 {rows.length} 单</span>
            {rows.length > 0 && (
              <Button asChild type="button" variant="outline" size="sm">
                <a href={exportHref}>
                  <Download className="mr-1.5 h-4 w-4" />
                  导出 Excel
                </a>
              </Button>
            )}
          </div>
        </div>
        <Table className="min-w-[1280px]" containerClassName="max-h-[560px]">
          <TableHeader>
              <TableRow>
                <TableHead className="sticky top-0 z-20 bg-background shadow-sm">归属月</TableHead>
                <TableHead className="sticky top-0 z-20 bg-background shadow-sm">订单号</TableHead>
                <TableHead className="sticky top-0 z-20 bg-background shadow-sm">店铺</TableHead>
                <TableHead className="sticky top-0 z-20 bg-background shadow-sm">业务员</TableHead>
                <TableHead className="sticky top-0 z-20 bg-background text-right shadow-sm">实收</TableHead>
                <TableHead className="sticky top-0 z-20 bg-background text-right shadow-sm">产品成本</TableHead>
                <TableHead className="sticky top-0 z-20 bg-background text-right shadow-sm">运费成本</TableHead>
                <TableHead className="sticky top-0 z-20 bg-background text-right shadow-sm">产品提成</TableHead>
                <TableHead className="sticky top-0 z-20 bg-background text-right shadow-sm">运费提成</TableHead>
                <TableHead className="sticky top-0 z-20 bg-background text-right shadow-sm">手续费</TableHead>
                <TableHead className="sticky top-0 z-20 bg-background text-right shadow-sm">利润</TableHead>
                <TableHead className="sticky top-0 z-20 bg-background text-right shadow-sm">利润率</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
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
                    {percentText(sharePercent(row.profit_amount, row.received_amount))}
                  </TableCell>
                </TableRow>
              ))}
              {rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={12} className="py-12 text-center text-muted-foreground">
                    该月份暂无双结清订单
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
      </section>
    </div>
  )
}
