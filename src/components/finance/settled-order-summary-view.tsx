'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { Download } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type {
  SettledDimensionSummary,
  SettledOrderSummary,
} from '@/lib/settled-order-summary'

const DIMENSIONS = [
  { key: 'shop', label: '店铺', column: '店铺' },
  { key: 'salesperson', label: '业务员', column: '业务员' },
  { key: 'product', label: '产品', column: '产品' },
  { key: 'productGroup', label: '产品品类', column: '产品品类' },
  { key: 'shippingCategory', label: '发货分类', column: '发货分类' },
  { key: 'country', label: '国家', column: '国家' },
] as const

type DimensionKey = (typeof DIMENSIONS)[number]['key']

const moneyFormat = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})
const quantityFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 })

function money(value: number | null) {
  return value == null ? '—' : `¥${moneyFormat.format(value)}`
}
function wan(value: number) {
  return `¥${(value / 10000).toFixed(1)}万`
}
function percent(value: number | null) {
  return value == null ? '—' : `${(value * 100).toFixed(1)}%`
}
function changeText(value: number | null) {
  if (value == null) return '—'
  return `${value > 0 ? '▲' : '▼'}${Math.abs(value * 100).toFixed(1)}%`
}
function changeClass(value: number | null) {
  if (value == null || value === 0) return 'text-muted-foreground'
  return value > 0 ? 'text-emerald-600' : 'text-rose-600'
}

function KpiCard({
  label,
  value,
  hint,
  hintClass,
  accent,
}: {
  label: string
  value: string
  hint?: string
  hintClass?: string
  accent?: string
}) {
  return (
    <div className="rounded-xl border bg-card p-4 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
      <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        {accent && <span className={cn('h-3.5 w-1 rounded-full', accent)} />}
        {label}
      </div>
      <div className="mt-2 text-2xl font-semibold tabular-nums tracking-tight">{value}</div>
      {hint && <div className={cn('mt-1 text-xs', hintClass ?? 'text-muted-foreground')}>{hint}</div>}
    </div>
  )
}

export interface SettledOrderSummaryViewProps {
  summary: SettledOrderSummary
  filters: {
    shop: string[]
    salesperson: string[]
    category: string[]
    q: string
  }
  periodLabel: string
}

export function SettledOrderSummaryView({
  summary,
  filters,
  periodLabel,
}: SettledOrderSummaryViewProps) {
  const [dimension, setDimension] = useState<DimensionKey>('shop')
  const [exporting, setExporting] = useState(false)

  const { totals, monthly, skipped, ratePlan } = summary
  const last = monthly.length > 0 ? monthly[monthly.length - 1] : undefined
  const previous = monthly.length > 1 ? monthly[monthly.length - 2] : undefined
  const revenueChange =
    last && previous && previous.revenue > 0
      ? (last.revenue - previous.revenue) / previous.revenue
      : null
  const profitChange =
    last?.profit != null && previous?.profit != null && previous.profit !== 0
      ? (last.profit - previous.profit) / Math.abs(previous.profit)
      : null
  const marginDelta =
    last?.margin != null && previous?.margin != null ? last.margin - previous.margin : null
  const costRatio = totals.profitRevenue > 0 ? totals.cost / totals.profitRevenue : null

  const dimensions: Record<DimensionKey, SettledDimensionSummary[]> = {
    shop: summary.shops,
    salesperson: summary.salespeople,
    product: summary.products,
    productGroup: summary.productGroups,
    shippingCategory: summary.shippingCategories,
    country: summary.countries,
  }
  const activeDimension = DIMENSIONS.find((item) => item.key === dimension)!
  const activeRows = dimensions[dimension]

  const chartMax = useMemo(
    () => Math.max(1, ...monthly.map((item) => Math.max(item.revenue, item.cost))),
    [monthly],
  )
  const shopMaxProfit = Math.max(1, ...summary.shops.map((item) => Math.max(item.profit ?? 0, 0)))

  function detailHref(period: string) {
    const params = new URLSearchParams()
    params.set('periodFrom', period)
    params.set('periodTo', period)
    if (filters.shop.length > 0) {
      for (const value of filters.shop) params.append('shop', value)
    }
    if (filters.salesperson.length > 0) {
      for (const value of filters.salesperson) params.append('salesperson', value)
    }
    if (filters.category.length > 0) {
      for (const value of filters.category) params.append('category', value)
    }
    if (filters.q) params.set('q', filters.q)
    return `/finance/settled-orders?${params.toString()}`
  }

  async function exportDimension() {
    if (exporting || activeRows.length === 0) return
    setExporting(true)
    const columns = [
      activeDimension.column,
      '订单数',
      '产品行',
      '数量',
      '产品实收（CNY）',
      '结算成本（CNY）',
      '产品毛利（CNY）',
      '毛利率',
    ]
    const rows = activeRows.map((row) => [
      row.sublabel ? `${row.label}（${row.sublabel}）` : row.label,
      row.orderCount,
      row.lineCount,
      row.quantity,
      row.revenue,
      row.cost,
      row.profit,
      percent(row.margin),
    ])
    const totalRow = [
      '合计',
      totals.orderCount,
      totals.lineCount,
      totals.quantity,
      totals.revenue,
      totals.cost,
      totals.profit,
      percent(totals.margin),
    ]
    try {
      const response = await fetch('/api/finance/performance/export/xlsx', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: `成本已结算${activeDimension.label}汇总_${periodLabel}.xlsx`,
          sheetName: `${activeDimension.label}汇总`,
          columns,
          rows,
          totalRow,
        }),
      })
      if (!response.ok) {
        let message = `导出失败（${response.status}）`
        try {
          const data = (await response.json()) as { error?: string }
          if (data?.error) message = data.error
        } catch {
          // 错误体不是 JSON 时保留默认提示
        }
        toast.error(message)
        return
      }
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `成本已结算${activeDimension.label}汇总_${periodLabel}.xlsx`
      link.click()
      URL.revokeObjectURL(url)
      toast.success('已导出汇总表')
    } catch {
      toast.error('导出失败，请稍后重试')
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
        <KpiCard
          label="对应实收"
          value={money(totals.revenue)}
          hint={
            last
              ? `${last.period} ${money(last.revenue)} · 环比 ${changeText(revenueChange)}`
              : '暂无实收'
          }
          hintClass={last ? changeClass(revenueChange) : undefined}
          accent="bg-sky-400"
        />
        <KpiCard
          label="结算成本"
          value={money(totals.cost)}
          hint={costRatio == null ? '成本为人民币' : `同口径每 1 元实收成本 ${money(costRatio)}`}
          accent="bg-slate-400"
        />
        <KpiCard
          label="产品毛利"
          value={money(totals.profit)}
          hint={last ? `环比 ${changeText(profitChange)}` : '暂无毛利'}
          hintClass={last ? changeClass(profitChange) : undefined}
          accent="bg-emerald-500"
        />
        <KpiCard
          label="产品毛利率"
          value={percent(totals.margin)}
          hint={
            marginDelta == null
              ? '只算产品本身'
              : `较上月 ${marginDelta >= 0 ? '+' : ''}${(marginDelta * 100).toFixed(1)}pp`
          }
          hintClass={changeClass(marginDelta)}
          accent="bg-indigo-500"
        />
        <KpiCard
          label="结算订单"
          value={`${totals.orderCount} 单`}
          hint={
            totals.averageOrderRevenue == null
              ? `${totals.lineCount} 条产品行`
              : `${totals.lineCount} 条产品行 · 平均每单实收 ${money(totals.averageOrderRevenue)}`
          }
          accent="bg-amber-400"
        />
      </div>

      {skipped.missingRateLineCount > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          当前筛选有 <b>{skipped.missingRateLineCount}</b> 条产品行（{skipped.missingRateOrderCount} 笔美元订单）
          缺订单汇率，未计入实收、成本与毛利率；在上方汇率条填好汇率并保存即可补算。
        </div>
      )}

      {skipped.revenueOnlyLineCount > 0 && (
        <div className="rounded-xl border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
          当前筛选有 <b>{skipped.revenueOnlyLineCount}</b> 条产品行缺有效结算成本，已计入对应实收，不计入毛利及毛利率。
        </div>
      )}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
        <section className="rounded-xl border bg-card p-4 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-semibold">月度实收与成本</h2>
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-sm bg-sky-300" /> 产品实收
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-sm bg-primary" /> 结算成本
              </span>
            </div>
          </div>
          {monthly.length === 0 ? (
            <p className="py-16 text-center text-sm text-muted-foreground">暂无月度数据</p>
          ) : (
            <div className="mt-4 flex min-h-56 items-end gap-4 overflow-x-auto pb-1">
              {monthly.map((item) => (
                <div key={item.period} className="flex min-w-16 flex-1 flex-col items-center">
                  <div className="text-[11px] tabular-nums text-muted-foreground">
                    {percent(item.margin)}
                  </div>
                  <div className="mt-1 flex h-40 w-full items-end justify-center gap-1.5">
                    <div
                      className="w-3 rounded-t bg-sky-300"
                      style={{ height: `${Math.max(2, (item.revenue / chartMax) * 100)}%` }}
                      title={`${item.period} 实收 ${money(item.revenue)}`}
                    />
                    <div
                      className="w-3 rounded-t bg-primary"
                      style={{ height: `${Math.max(2, (item.cost / chartMax) * 100)}%` }}
                      title={`${item.period} 成本 ${money(item.cost)}`}
                    />
                  </div>
                  <div className="mt-2 text-xs tabular-nums text-muted-foreground">{item.period}</div>
                  <div className="text-[11px] tabular-nums">{wan(item.revenue)}</div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-xl border bg-card p-4 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="font-semibold">店铺毛利排名</h2>
            <span className="text-xs text-muted-foreground">按产品毛利</span>
          </div>
          {summary.shops.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">暂无店铺数据</p>
          ) : (
            <ol className="mt-3 space-y-3">
              {summary.shops.map((shop, index) => (
                <li key={shop.key}>
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="w-4 text-xs tabular-nums text-muted-foreground">
                        {shop.profit == null ? '—' : index + 1}
                      </span>
                      <span className="truncate font-medium">{shop.label}</span>
                    </span>
                    <span className="shrink-0 tabular-nums font-medium">{percent(shop.margin)}</span>
                  </div>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-100">
                    {shop.profit != null && (
                      <div
                        className="h-full rounded-full bg-primary/70"
                        style={{ width: `${Math.max(3, (Math.max(shop.profit, 0) / shopMaxProfit) * 100)}%` }}
                      />
                    )}
                  </div>
                  <div className="mt-1 text-[11px] tabular-nums text-muted-foreground">
                    实收 {money(shop.revenue)} · 成本 {money(shop.cost)} · 毛利 {money(shop.profit)}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>

      <section className="overflow-hidden rounded-xl border bg-card shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b px-4 py-3">
          <h2 className="font-semibold">按结算年月汇总</h2>
          <span className="text-xs text-muted-foreground">点击月份可跳转明细</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-sm">
            <thead className="bg-slate-50 text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5 font-medium">结算年月</th>
                <th className="px-3 py-2.5 text-right font-medium">订单</th>
                <th className="px-3 py-2.5 text-right font-medium">产品行</th>
                <th className="px-3 py-2.5 text-right font-medium">数量</th>
                <th className="px-3 py-2.5 text-right font-medium">对应实收</th>
                <th className="px-3 py-2.5 text-right font-medium">结算成本</th>
                <th className="px-3 py-2.5 text-right font-medium">产品毛利</th>
                <th className="px-3 py-2.5 text-right font-medium">毛利率</th>
                <th className="px-3 py-2.5 text-right font-medium">毛利环比</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {[...monthly].reverse().map((item) => (
                <tr key={item.period} className="border-t">
                  <td className="px-4 py-2.5 font-medium tabular-nums">{item.period}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{item.orderCount}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{item.lineCount}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">
                    {quantityFormat.format(item.quantity)}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{money(item.revenue)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{money(item.cost)}</td>
                  <td className="px-3 py-2.5 text-right font-medium tabular-nums">
                    {money(item.profit)}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{percent(item.margin)}</td>
                  <td
                    className={cn(
                      'px-3 py-2.5 text-right tabular-nums',
                      changeClass(item.profitChange),
                    )}
                  >
                    {changeText(item.profitChange)}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <Link
                      href={detailHref(item.period)}
                      className="text-xs font-medium text-primary hover:underline"
                    >
                      查看明细 →
                    </Link>
                  </td>
                </tr>
              ))}
              {monthly.length === 0 && (
                <tr>
                  <td colSpan={10} className="py-10 text-center text-muted-foreground">
                    当前筛选没有可汇总的已结算产品行
                  </td>
                </tr>
              )}
            </tbody>
            <tfoot className="border-t bg-slate-50/70 text-sm">
              <tr>
                <td className="px-4 py-2.5 font-semibold">合计</td>
                <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                  {totals.orderCount}
                </td>
                <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                  {totals.lineCount}
                </td>
                <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                  {quantityFormat.format(totals.quantity)}
                </td>
                <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                  {money(totals.revenue)}
                </td>
                <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                  {money(totals.cost)}
                </td>
                <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                  {money(totals.profit)}
                </td>
                <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                  {percent(totals.margin)}
                </td>
                <td colSpan={2} />
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      <section className="overflow-hidden rounded-xl border bg-card shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
          <div className="inline-flex flex-wrap gap-0.5 rounded-full border bg-card p-0.5 text-sm">
            {DIMENSIONS.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setDimension(item.key)}
                className={cn(
                  'rounded-full px-3.5 py-1.5 transition',
                  dimension === item.key
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={exporting || activeRows.length === 0}
            onClick={exportDimension}
          >
            <Download className="mr-1.5 h-4 w-4" />
            {exporting ? '导出中…' : '导出汇总'}
          </Button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-sm">
            <thead className="bg-slate-50 text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5 font-medium">{activeDimension.column}</th>
                <th className="px-3 py-2.5 text-right font-medium">订单</th>
                <th className="px-3 py-2.5 text-right font-medium">产品行</th>
                <th className="px-3 py-2.5 text-right font-medium">数量</th>
                <th className="px-3 py-2.5 text-right font-medium">产品实收</th>
                <th className="px-3 py-2.5 text-right font-medium">结算成本</th>
                <th className="px-3 py-2.5 text-right font-medium">产品毛利</th>
                <th className="px-4 py-2.5 text-right font-medium">毛利率</th>
              </tr>
            </thead>
            <tbody>
              {activeRows.map((row) => (
                <tr key={row.key} className="border-t">
                  <td className="px-4 py-2.5">
                    <div className="font-medium">{row.label}</div>
                    {row.sublabel && (
                      <div className="text-xs text-muted-foreground">{row.sublabel}</div>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{row.orderCount}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{row.lineCount}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">
                    {quantityFormat.format(row.quantity)}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{money(row.revenue)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{money(row.cost)}</td>
                  <td className="px-3 py-2.5 text-right font-medium tabular-nums">
                    {money(row.profit)}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{percent(row.margin)}</td>
                </tr>
              ))}
              {activeRows.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-muted-foreground">
                    当前维度没有数据
                  </td>
                </tr>
              )}
            </tbody>
            <tfoot className="border-t bg-slate-50/70">
              <tr>
                <td className="px-4 py-2.5 font-semibold">合计</td>
                <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                  {totals.orderCount}
                </td>
                <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                  {totals.lineCount}
                </td>
                <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                  {quantityFormat.format(totals.quantity)}
                </td>
                <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                  {money(totals.revenue)}
                </td>
                <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                  {money(totals.cost)}
                </td>
                <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                  {money(totals.profit)}
                </td>
                <td className="px-4 py-2.5 text-right font-semibold tabular-nums">
                  {percent(totals.margin)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      <p className="rounded-xl border bg-muted/30 px-4 py-3 text-xs leading-6 text-muted-foreground">
        口径说明：产品毛利 = 产品实收 − 结算成本（单位成本 × 数量），只计算产品本身，不扣运费、提成与手续费；产品实收与台账一致，为明细静态实收加生效的产品行收款分摊；
        USD 订单按订单汇率折算人民币，缺汇率的行单列「待补汇率」。有可折算的产品实收即计入「对应实收」；成本未填不参与毛利及毛利率，归档成本为 0 的按 0 计算。毛利率仅以参与毛利计算的产品实收为分母；
        取消结算后对应产品行自动从汇总中移除；已结算成本可在明细页带原因调整，调整会追加审计记录并同步影响本页汇总与利润核算。
        产品品类取产品库当前品类（定制产品取最新版本品类），未分类单列「未分类」；发货分类未填写时单列「未分类」；国家取客户当前国家，未填写单列「（未填写）」。
        {ratePlan.totalOrders > 0 && (
          <>
            {' '}当前筛选 {ratePlan.totalOrders} 笔订单，其中美元 {ratePlan.usdOrders} 笔、人民币{' '}
            {ratePlan.cnyOrders} 笔。
          </>
        )}
      </p>
    </div>
  )
}
