'use client'

import { useMemo, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { ArrowLeft, Eye, EyeOff } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { ProfitRangeFilter } from '@/components/finance/profit-range-filter'
import {
  maskCountText,
  maskMoneyText,
  maskPercentText,
} from '@/components/finance/profit-privacy'
import {
  filterRowsByBusinessLine,
  formatCnyCompact,
  summarizeCustomerBusinessLines,
  type CustomerBusinessLine,
} from '@/lib/customer-profit-analysis'
import {
  SHIPPING_CATEGORY_OPTIONS,
  SHIPPING_GROUPS,
  buildProductCategoryProfitAnalysis,
  filterRowsByShippingCategory,
  filterRowsByShippingGroup,
  filterRowsForCategoryQuadrant,
  summarizeShippingCategories,
  type ProductCategoryProfitAnalysis,
  type ProductCategoryQuadrant,
  type ProductCategoryShippingSlice,
  type ShippingCategoryKey,
} from '@/lib/product-category-profit-analysis'
import type { BusinessOrderProfitRow } from '@/lib/business-order-profit-query'
import {
  profitRangeLabel,
  profitYearOptions,
  type ProfitRange,
} from '@/lib/profit-range'

const MONEY = new Intl.NumberFormat('zh-CN', {
  style: 'currency',
  currency: 'CNY',
  maximumFractionDigits: 0,
})

const money = (value: number) => MONEY.format(value)
const percent = (value: number | null, digits = 1) =>
  value === null || !Number.isFinite(value) ? '—' : `${value.toFixed(digits)}%`

const SHIPPING_COLORS: Record<ShippingCategoryKey, string> = {
  stock: '#2563eb',
  sample: '#0ea5e9',
  custom_sample: '#d97706',
  custom: '#7c3aed',
  purchase: '#0d9488',
  uncategorized: '#94a3b8',
}

const HIDDEN_BAR_STYLE = {
  backgroundImage:
    'repeating-linear-gradient(135deg, #eef2f7 0, #eef2f7 8px, #e5eaf2 8px, #e5eaf2 16px)',
}

/** 单元格热力底色：占比越高颜色越深，隐藏数据时不外泄比例。 */
function tint(color: string, share: number) {
  const clamped = Math.max(0, Math.min(1, share))
  const alpha = Math.round(clamped * 55 + 14)
  return `${color}${alpha.toString(16).padStart(2, '0')}`
}

function marginClass(value: number | null) {
  if (value === null) return 'text-muted-foreground'
  if (value >= 20) return 'text-emerald-600'
  if (value >= 0) return 'text-amber-600'
  return 'text-rose-600'
}

function marginPillClass(value: number | null) {
  if (value === null) return 'bg-muted'
  if (value >= 20) return 'bg-emerald-50'
  if (value >= 0) return 'bg-amber-50'
  return 'bg-rose-50'
}

function Metric({
  label,
  value,
  note,
  accent,
}: {
  label: string
  value: string
  note?: ReactNode
  accent?: boolean
}) {
  return (
    <Card className={accent ? 'border-primary/25 bg-primary/[0.04]' : undefined}>
      <CardContent className="p-4">
        <div className={`text-base ${accent ? 'text-primary' : 'text-muted-foreground'}`}>{label}</div>
        <div className={`mt-1 text-2xl font-semibold tabular-nums ${accent ? 'text-primary' : ''}`}>
          {value}
        </div>
        {note && <div className="mt-1 text-sm leading-5 text-muted-foreground">{note}</div>}
      </CardContent>
    </Card>
  )
}

function HiddenBlock({ label = '数据已隐藏' }: { label?: string }) {
  return (
    <div
      className="flex h-full min-h-24 w-full items-center justify-center rounded-lg text-sm font-medium text-muted-foreground"
      style={HIDDEN_BAR_STYLE}
    >
      {label}
    </div>
  )
}

function ShippingLegend({
  slices,
}: {
  slices: ProductCategoryShippingSlice[]
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground">
      {slices.map((slice) => (
        <span key={slice.key} className="inline-flex items-center gap-1.5">
          <i
            className="h-2 w-2 rounded-sm"
            style={{ backgroundColor: SHIPPING_COLORS[slice.key] }}
          />
          {slice.label}
        </span>
      ))}
    </div>
  )
}

/** 品类 × 发货分类 透视：一眼看清每个品类下各发货分类的实收/利润结构。 */
function CategoryShippingPivot({
  analysis,
  shippingColumns,
  hidden,
}: {
  analysis: ProductCategoryProfitAnalysis
  shippingColumns: ProductCategoryShippingSlice[]
  hidden: boolean
}) {
  const [metric, setMetric] = useState<'received' | 'profit'>('received')
  const categories = analysis.categories
  const activeColumns = shippingColumns.filter(
    (slice) => slice.key !== 'uncategorized' || slice.lineCount > 0,
  )
  const metricValue = (slice: ProductCategoryShippingSlice) =>
    metric === 'received' ? slice.received : slice.profit
  const rowValue = (category: ProductCategoryProfitAnalysis['categories'][number]) =>
    metric === 'received' ? category.received : category.profit
  const rowAbsShare = (category: ProductCategoryProfitAnalysis['categories'][number]) => {
    const values = category.shipping.map((slice) => Math.abs(metricValue(slice)))
    const total = values.reduce((sum, value) => sum + value, 0)
    return { values, total }
  }

  return (
    <section className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b px-5 py-3">
        <div>
          <h2 className="text-base font-medium">品类 × 发货分类 透视</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            行为产品品类，列为该品类内各发货分类的{' '}
            {metric === 'received' ? '实收' : '利润'}；单元格底色越深表示占比越高
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="inline-flex rounded-lg border bg-muted/40 p-0.5" role="group" aria-label="透视指标">
            {([
              ['received', '实收'],
              ['profit', '利润'],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setMetric(value)}
                aria-pressed={metric === value}
                className={`rounded-md px-2.5 py-1 text-sm font-medium transition-colors ${
                  metric === value
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="px-5 pt-3">
        <ShippingLegend slices={activeColumns} />
      </div>
      <div className="max-h-[430px] overflow-auto px-5 pb-5 pt-3">
        {categories.length === 0 ? (
          <div className="py-10 text-center text-base text-muted-foreground">
            所选范围暂无已双结清商品行
          </div>
        ) : (
          <table className="w-full min-w-[980px] border-separate border-spacing-0 text-base">
            <thead className="sticky top-0 z-10 bg-card">
              <tr className="text-sm text-muted-foreground">
                <th className="border-b pb-2 pr-3 text-left font-medium">产品品类</th>
                {activeColumns.map((slice) => (
                  <th key={slice.key} className="border-b px-1.5 pb-2 text-right font-medium">
                    <span className="inline-flex items-center gap-1">
                      <i
                        className="h-1.5 w-1.5 rounded-sm"
                        style={{ backgroundColor: SHIPPING_COLORS[slice.key] }}
                      />
                      {slice.label}
                    </span>
                  </th>
                ))}
                <th className="border-b px-1.5 pb-2 text-right font-medium">合计</th>
                <th className="border-b px-1.5 pb-2 text-right font-medium">利润率</th>
                <th className="border-b pl-1.5 pb-2 text-right font-medium">订单</th>
              </tr>
            </thead>
            <tbody>
              {categories.map((category) => {
                const { values, total } = rowAbsShare(category)
                return (
                  <tr key={category.key} className="border-b last:border-0">
                    <td className="border-b py-2 pr-3 align-middle">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="max-w-[180px] truncate font-medium" title={category.name}>
                          {category.name}
                        </span>
                        <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[12px] text-muted-foreground">
                          {maskCountText(hidden, category.productCount)} SKU
                        </span>
                      </div>
                      <div className="mt-0.5 text-[13px] tabular-nums text-muted-foreground">
                        实收 {maskMoneyText(hidden, money(category.received))}
                      </div>
                    </td>
                    {activeColumns.map((column) => {
                      const index = category.shipping.findIndex((slice) => slice.key === column.key)
                      const slice = category.shipping[index]
                      const value = metricValue(slice)
                      const share = total > 0 ? values[index] / total : 0
                      return (
                        <td
                          key={column.key}
                          className="border-b px-1 py-1.5 text-right align-middle"
                        >
                          <div
                            className={`rounded px-1.5 py-1 text-sm tabular-nums ${
                              metric === 'profit' && value < 0 ? 'text-rose-600' : ''
                            }`}
                            style={
                              hidden || value === 0
                                ? undefined
                                : { backgroundColor: tint(SHIPPING_COLORS[column.key], share) }
                            }
                          >
                            {value === 0 ? (
                              <span className="text-muted-foreground/50">—</span>
                            ) : (
                              maskMoneyText(hidden, money(value))
                            )}
                          </div>
                        </td>
                      )
                    })}
                    <td className="border-b px-1.5 py-2 text-right text-sm font-medium tabular-nums">
                      {maskMoneyText(hidden, money(rowValue(category)))}
                    </td>
                    <td
                      className={`border-b px-1.5 py-2 text-right text-sm tabular-nums ${marginClass(category.margin)}`}
                    >
                      {maskPercentText(hidden, percent(category.margin))}
                    </td>
                    <td className="border-b py-2 pl-1.5 text-right text-sm tabular-nums text-muted-foreground">
                      {maskCountText(hidden, category.orderCount)}
                    </td>
                  </tr>
                )
              })}
            </tbody>
            <tfoot className="font-medium">
              <tr>
                <td className="sticky bottom-0 bg-card py-2 pr-3 text-sm shadow-[0_-1px_0_#e5e7eb]">
                  合计
                </td>
                {activeColumns.map((column) => {
                  const slice = analysis.shippingTotals.find(
                    (item) => item.key === column.key,
                  )
                  const value = slice ? metricValue(slice) : 0
                  return (
                    <td
                      key={column.key}
                      className="sticky bottom-0 bg-card px-1.5 py-2 text-right text-sm tabular-nums shadow-[0_-1px_0_#e5e7eb]"
                    >
                      {value === 0 && metric === 'received'
                        ? '—'
                        : maskMoneyText(hidden, money(value))}
                    </td>
                  )
                })}
                <td className="sticky bottom-0 bg-card px-1.5 py-2 text-right text-sm tabular-nums shadow-[0_-1px_0_#e5e7eb]">
                  {maskMoneyText(
                    hidden,
                    money(
                      metric === 'received' ? analysis.totals.received : analysis.totals.profit,
                    ),
                  )}
                </td>
                <td
                  className={`sticky bottom-0 bg-card px-1.5 py-2 text-right text-sm tabular-nums shadow-[0_-1px_0_#e5e7eb] ${marginClass(analysis.totals.margin)}`}
                >
                  {maskPercentText(hidden, percent(analysis.totals.margin))}
                </td>
                <td className="sticky bottom-0 bg-card py-2 pl-1.5 text-right text-sm tabular-nums text-muted-foreground shadow-[0_-1px_0_#e5e7eb]">
                  {maskCountText(hidden, analysis.totals.orderCount)}
                </td>
              </tr>
            </tfoot>
          </table>
        )}
      </div>
    </section>
  )
}

/** 品类实收排行，按发货分类堆叠。 */
function TopCategoryPanel({
  analysis,
  shippingColumns,
  hidden,
}: {
  analysis: ProductCategoryProfitAnalysis
  shippingColumns: ProductCategoryShippingSlice[]
  hidden: boolean
}) {
  const categories = analysis.topCategories
  const maxReceived = categories[0]?.received ?? 0
  return (
    <section className="rounded-xl border bg-card">
      <div className="border-b px-5 py-3">
        <h2 className="text-base font-medium">品类实收 TOP10 · 发货分类构成</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          按品类实收降序 · 色块为该品类在各发货分类上的实收拆分
        </p>
        <div className="mt-2">
          <ShippingLegend slices={shippingColumns} />
        </div>
      </div>
      <div className="space-y-3 p-5">
        {categories.length === 0 && (
          <div className="py-8 text-center text-base text-muted-foreground">
            所选范围暂无已双结清商品行
          </div>
        )}
        {categories.map((category, index) => {
          const barWidth = maxReceived > 0 ? (category.received / maxReceived) * 100 : 0
          const segments = category.shipping.filter((slice) => slice.received > 0)
          return (
            <div key={category.key} className="space-y-1.5">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-base">
                <span className="w-5 shrink-0 text-sm tabular-nums text-muted-foreground">
                  {index + 1}
                </span>
                <span className="min-w-0 flex-1 truncate font-medium" title={category.name}>
                  {category.name}
                </span>
                <span className="text-sm tabular-nums text-muted-foreground">
                  {maskCountText(hidden, category.productCount)} SKU ·{' '}
                  {maskCountText(hidden, category.orderCount)} 单
                </span>
                <span className="text-sm tabular-nums text-muted-foreground">
                  实收 {maskMoneyText(hidden, money(category.received))}
                </span>
                <span className="text-sm tabular-nums text-muted-foreground">
                  利润 {maskMoneyText(hidden, money(category.profit))}
                </span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[13px] font-medium tabular-nums ${marginClass(category.margin)} ${marginPillClass(category.margin)}`}
                >
                  {maskPercentText(hidden, percent(category.margin))}
                </span>
              </div>
              {hidden ? (
                <div className="h-5 rounded" style={HIDDEN_BAR_STYLE} />
              ) : (
                <div className="flex h-5 overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="flex h-full overflow-hidden rounded-full"
                    style={{ width: `${Math.max(0, Math.min(100, barWidth))}%` }}
                  >
                    {segments.map((slice) => (
                      <div
                        key={slice.key}
                        className="h-full first:rounded-l-full last:rounded-r-full"
                        style={{
                          width: `${(slice.received / category.received) * 100}%`,
                          backgroundColor: SHIPPING_COLORS[slice.key],
                        }}
                        title={`${slice.label}：实收 ${money(slice.received)} · 利润 ${money(slice.profit)}`}
                      />
                    ))}
                  </div>
                </div>
              )}
              {!hidden && category.profit < 0 && (
                <p className="pl-7 text-[13px] text-rose-600">该品类整体亏损</p>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}

/** 发货分类结构：整体口径下各发货分类的贡献，点击可联动筛选。 */
function ShippingStructurePanel({
  slices,
  active,
  onSelect,
  hidden,
}: {
  slices: ProductCategoryShippingSlice[]
  active: ShippingCategoryKey | 'all'
  onSelect: (key: ShippingCategoryKey) => void
  hidden: boolean
}) {
  const visible = slices.filter((slice) => slice.lineCount > 0)
  const totalReceived = visible.reduce((sum, slice) => sum + slice.received, 0)
  return (
    <section className="rounded-xl border bg-card">
      <div className="border-b px-5 py-3">
        <h2 className="text-base font-medium">发货分类结构</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          当前业务线下各发货分类的整体贡献 · 点击行可筛选
        </p>
      </div>
      <div className="space-y-4 p-5">
        {visible.length === 0 ? (
          <div className="py-8 text-center text-base text-muted-foreground">所选范围暂无商品行</div>
        ) : (
          <>
            <div className="flex h-3 overflow-hidden rounded-full bg-slate-100">
              {!hidden &&
                visible.map((slice) => (
                  <div
                    key={slice.key}
                    className="h-full"
                    style={{
                      width: `${totalReceived > 0 ? (slice.received / totalReceived) * 100 : 0}%`,
                      backgroundColor: SHIPPING_COLORS[slice.key],
                    }}
                    title={`${slice.label} 实收占比 ${percent(
                      totalReceived > 0 ? (slice.received / totalReceived) * 100 : 0,
                    )}`}
                  />
                ))}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[400px] text-base">
                <thead>
                  <tr className="border-b text-sm text-muted-foreground">
                    <th className="pb-2 text-left font-medium">发货分类</th>
                    <th className="pb-2 text-right font-medium">实收</th>
                    <th className="pb-2 text-right font-medium">利润</th>
                    <th className="pb-2 text-right font-medium">利润率</th>
                    <th className="pb-2 pl-2 text-right font-medium">订单</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((slice) => {
                    const share =
                      totalReceived > 0 ? (slice.received / totalReceived) * 100 : 0
                    const isActive = active === slice.key
                    return (
                      <tr
                        key={slice.key}
                        onClick={() => onSelect(slice.key)}
                        className={`cursor-pointer border-b last:border-0 transition-colors ${
                          isActive ? 'bg-primary/[0.06]' : 'hover:bg-muted/40'
                        }`}
                        title={isActive ? '再次点击取消筛选' : `只看${slice.label}`}
                      >
                        <td className="py-2 pr-2">
                          <div className="flex items-center gap-1.5 text-sm">
                            <i
                              className="h-2 w-2 shrink-0 rounded-sm"
                              style={{ backgroundColor: SHIPPING_COLORS[slice.key] }}
                            />
                            <span className={isActive ? 'font-medium' : ''}>{slice.label}</span>
                            <span className="text-[13px] tabular-nums text-muted-foreground">
                              {maskPercentText(hidden, percent(share))}
                            </span>
                          </div>
                        </td>
                        <td className="py-2 text-right text-sm tabular-nums">
                          {maskMoneyText(hidden, money(slice.received))}
                        </td>
                        <td className="py-2 text-right text-sm tabular-nums">
                          {maskMoneyText(hidden, money(slice.profit))}
                        </td>
                        <td
                          className={`py-2 text-right text-sm tabular-nums ${marginClass(slice.margin)}`}
                        >
                          {maskPercentText(hidden, percent(slice.margin))}
                        </td>
                        <td className="py-2 pl-2 text-right text-sm tabular-nums text-muted-foreground">
                          {maskCountText(hidden, slice.orderCount)}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {active !== 'all' && (
              <p className="text-[13px] text-muted-foreground">
                当前只看「{SHIPPING_CATEGORY_OPTIONS.find((item) => item.key === active)?.label}
                」，上方筛选栏可切回全部发货分类。
              </p>
            )}
          </>
        )}
      </div>
    </section>
  )
}

function ConcentrationPanel({
  analysis,
  hidden,
}: {
  analysis: ProductCategoryProfitAnalysis
  hidden: boolean
}) {
  return (
    <section className="rounded-xl border bg-card">
      <div className="border-b px-5 py-3">
        <h2 className="text-base font-medium">品类利润集中度</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          按品类实收降序累计 · 共 {maskCountText(hidden, analysis.totals.categoryCount)} 个品类
        </p>
      </div>
      <div className="space-y-3 p-5">
        {analysis.concentration.map((row) => (
          <div key={row.label} className="grid grid-cols-[76px_1fr] items-center gap-3">
            <div className="text-sm text-muted-foreground">
              <div className="font-medium text-foreground">{row.label}</div>
              <div>{maskCountText(hidden, row.count)} 个</div>
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <div
                  className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100"
                  style={hidden ? HIDDEN_BAR_STYLE : undefined}
                >
                  {!hidden && (
                    <div
                      className="h-full rounded-full bg-blue-500"
                      style={{ width: `${Math.max(0, Math.min(100, row.receivedShare))}%` }}
                    />
                  )}
                </div>
                <span className="w-14 text-right text-sm tabular-nums text-muted-foreground">
                  {maskPercentText(hidden, percent(row.receivedShare))}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <div
                  className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100"
                  style={hidden ? HIDDEN_BAR_STYLE : undefined}
                >
                  {!hidden && (
                    <div
                      className={`h-full rounded-full ${row.profit >= 0 ? 'bg-emerald-500' : 'bg-rose-500'}`}
                      style={{ width: `${Math.max(0, Math.min(100, row.profitShare))}%` }}
                    />
                  )}
                </div>
                <span className="w-14 text-right text-sm tabular-nums text-muted-foreground">
                  {maskPercentText(hidden, percent(row.profitShare))}
                </span>
              </div>
            </div>
          </div>
        ))}
        <div className="flex items-center gap-4 border-t pt-3 text-sm text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <i className="h-2 w-2 rounded-sm bg-blue-500" />
            实收占比
          </span>
          <span className="inline-flex items-center gap-1.5">
            <i className="h-2 w-2 rounded-sm bg-emerald-500" />
            利润占比
          </span>
        </div>
      </div>
    </section>
  )
}

function MarginBucketPanel({
  analysis,
  hidden,
}: {
  analysis: ProductCategoryProfitAnalysis
  hidden: boolean
}) {
  return (
    <section className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3">
        <div>
          <h2 className="text-base font-medium">品类利润率分布</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            按品类利润率分档 · 品类数 {maskCountText(hidden, analysis.totals.categoryCount)}
          </p>
        </div>
        <span className="text-sm text-muted-foreground">实收为 0 的品类不参与分档</span>
      </div>
      <div className="overflow-x-auto p-5">
        <table className="w-full min-w-[600px] text-base">
          <thead>
            <tr className="border-b text-sm text-muted-foreground">
              <th className="pb-2 text-left font-medium">利润率档位</th>
              <th className="pb-2 text-right font-medium">品类数</th>
              <th className="pb-2 text-right font-medium">实收</th>
              <th className="pb-2 text-right font-medium">利润</th>
              <th className="pb-2 text-right font-medium">利润率</th>
              <th className="w-28 pb-2 pl-4 text-left font-medium">利润占比</th>
            </tr>
          </thead>
          <tbody>
            {analysis.marginBuckets.map((bucket) => (
              <tr key={bucket.key} className="border-b last:border-0">
                <td className={`py-2.5 pr-2 text-sm ${marginClass(bucket.key === 'loss' ? -1 : bucket.margin)}`}>
                  {bucket.label}
                </td>
                <td className="py-2.5 text-right text-sm tabular-nums">
                  {maskCountText(hidden, bucket.categoryCount)}
                </td>
                <td className="py-2.5 text-right text-sm tabular-nums">
                  {maskMoneyText(hidden, money(bucket.received))}
                </td>
                <td className="py-2.5 text-right text-sm tabular-nums">
                  {maskMoneyText(hidden, money(bucket.profit))}
                </td>
                <td className={`py-2.5 text-right text-sm tabular-nums ${marginClass(bucket.margin)}`}>
                  {maskPercentText(hidden, percent(bucket.margin))}
                </td>
                <td className="py-2.5 pl-4">
                  <div className="flex items-center gap-2">
                    <div
                      className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100"
                      style={hidden ? HIDDEN_BAR_STYLE : undefined}
                    >
                      {!hidden && (
                        <div
                          className={`h-full rounded-full ${
                            bucket.profit < 0 ? 'bg-rose-500' : 'bg-emerald-500'
                          }`}
                          style={{
                            width: `${Math.max(0, Math.min(100, bucket.profitShare))}%`,
                          }}
                        />
                      )}
                    </div>
                    <span className="w-12 text-right text-[13px] tabular-nums text-muted-foreground">
                      {maskPercentText(hidden, percent(bucket.profitShare))}
                    </span>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {analysis.marginBuckets.every((bucket) => bucket.categoryCount === 0) && (
          <p className="py-6 text-center text-base text-muted-foreground">所选范围暂无可分档品类</p>
        )}
      </div>
    </section>
  )
}

function QuadrantChart({
  title,
  subtitle,
  quadrant,
  hidden,
}: {
  title: string
  subtitle: string
  quadrant: ProductCategoryQuadrant
  hidden: boolean
}) {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)
  const width = 700
  const height = 380
  const padding = { top: 20, right: 36, bottom: 42, left: 46 }
  const plotWidth = width - padding.left - padding.right
  const plotHeight = height - padding.top - padding.bottom
  const labelFontSize = 12

  // 坐标刻度与标签避让只随数据变化；悬停切换时不再重复计算。
  const geometry = useMemo(() => {
    const margins = quadrant.points.map((point) => point.marginValue)
    const sortedMargins = [...margins].sort((left, right) => left - right)
    const marginLow =
      sortedMargins.length >= 8
        ? sortedMargins[Math.floor((sortedMargins.length - 1) * 0.05)]
        : Math.min(...margins, 0)
    const marginHigh =
      sortedMargins.length >= 8
        ? sortedMargins[Math.ceil((sortedMargins.length - 1) * 0.95)]
        : Math.max(...margins, 5)
    const rawMinY = Math.min(0, quadrant.marginSplit, marginLow)
    const rawMaxY = Math.max(5, quadrant.marginSplit, marginHigh)
    const yPad = Math.max(2, (rawMaxY - rawMinY) * 0.12)
    const minY = rawMinY - yPad
    const maxY = rawMaxY + yPad

    const logs = quadrant.points.map((point) => Math.log10(Math.max(1, point.xValue)))
    const rawMinX = Math.min(...logs)
    const rawMaxX = Math.max(...logs)
    const xPad = Math.max(0.05, (rawMaxX - rawMinX) * 0.06)
    const minX = rawMinX - xPad
    const maxX = rawMaxX + xPad

    // 横轴以实收中位数为界分成左右等宽两段，各自按对数刻度铺开：
    // 品类实收两极分化时（大量小单品类 + 少量大单品类），单段对数轴会把右半区压得很窄。
    const splitLog = Math.log10(Math.max(1, quadrant.amountSplit))
    const centerX = padding.left + plotWidth / 2
    const plotLogX = (logValue: number) => {
      const clamped = Math.min(maxX, Math.max(minX, logValue))
      if (clamped <= splitLog) {
        const span = splitLog - minX
        const ratio = span <= 0 ? 0 : (clamped - minX) / span
        return padding.left + ratio * (centerX - padding.left)
      }
      const span = maxX - splitLog
      const ratio = span <= 0 ? 0 : (clamped - splitLog) / span
      return centerX + ratio * (padding.left + plotWidth - centerX)
    }
    const plotX = (value: number) => plotLogX(Math.log10(Math.max(1, value)))
    const plotY = (value: number) =>
      padding.top + (1 - (value - minY) / (maxY - minY)) * plotHeight

    const splitX = centerX
    const splitY = plotY(quadrant.marginSplit)

    const xTicks = [1 / 3, 2 / 3].flatMap((fraction) => {
      const leftLog = minX + (splitLog - minX) * fraction
      const rightLog = splitLog + (maxX - splitLog) * fraction
      return [
        { value: 10 ** leftLog, x: plotLogX(leftLog) },
        { value: 10 ** rightLog, x: plotLogX(rightLog) },
      ]
    }).sort((left, right) => left.x - right.x)
    const yTicks = Array.from({ length: 5 }, (_, index) => {
      const value = minY + ((maxY - minY) * index) / 4
      return { value, y: plotY(value) }
    })

    const maxReceived = quadrant.points[0]?.received ?? 1
    const pointsPlotted = quadrant.points
      .map((point) => {
        const radius = 4 + Math.min(5, Math.sqrt(point.received / maxReceived) * 5)
        const plottedMargin = Math.min(rawMaxY, Math.max(rawMinY, point.marginValue))
        return { point, radius, cx: plotX(point.xValue), cy: plotY(plottedMargin) }
      })
      .sort((left, right) => left.cx - right.cx)

    // 给每个圆点排一个不互相遮挡的品类名标签
    const textWidth = (text: string) => {
      let sum = 0
      for (const ch of text) sum += ch.charCodeAt(0) > 255 ? labelFontSize : labelFontSize * 0.58
      return sum
    }
    // 避让区域：已摆放的标签 + 所有圆点本身
    const placedLabelBoxes: Array<{ x1: number; y1: number; x2: number; y2: number }> =
      pointsPlotted.map(({ cx, cy, radius }) => ({
        x1: cx - radius - 2,
        y1: cy - radius - 2,
        x2: cx + radius + 2,
        y2: cy + radius + 2,
      }))
    const labelLayout = new Map<string, { x: number; y: number; anchor: 'start' | 'end' }>()
    for (const item of pointsPlotted) {
      const boxWidth = textWidth(item.point.name)
      const gap = item.radius + 4
      const sides: Array<{ anchor: 'start' | 'end'; x: number }> = []
      if (item.cx + gap + boxWidth <= width - 4) sides.push({ anchor: 'start', x: item.cx + gap })
      if (item.cx - gap - boxWidth >= 4) sides.push({ anchor: 'end', x: item.cx - gap })
      if (sides.length === 0) {
        sides.push({
          anchor: 'start',
          x: Math.max(4, Math.min(width - 4 - boxWidth, item.cx + gap)),
        })
      }
      const offsets = [3.5, -8, 15, -19, 26, -30, 38, -42]
      let chosen: { x: number; y: number; anchor: 'start' | 'end' } | null = null
      for (const side of sides) {
        const x1 = side.anchor === 'start' ? side.x : side.x - boxWidth
        const x2 = x1 + boxWidth
        for (const offset of offsets) {
          const y = Math.min(height - 24, Math.max(padding.top + 9, item.cy + offset))
          const box = { x1: x1 - 1, y1: y - labelFontSize + 1, x2: x2 + 1, y2: y + 2 }
          const overlaps = placedLabelBoxes.some(
            (other) =>
              box.x1 < other.x2 && box.x2 > other.x1 && box.y1 < other.y2 && box.y2 > other.y1,
          )
          if (!overlaps) {
            chosen = { x: side.x, y, anchor: side.anchor }
            placedLabelBoxes.push(box)
            break
          }
        }
        if (chosen) break
      }
      if (!chosen) {
        const side = sides[0]
        chosen = { x: side.x, y: item.cy + 3.5, anchor: side.anchor }
      }
      labelLayout.set(item.point.key, chosen)
    }

    return { splitX, splitY, xTicks, yTicks, pointsPlotted, labelLayout }
  }, [quadrant])
  const { splitX, splitY, xTicks, yTicks, pointsPlotted, labelLayout } = geometry
  const pointColor = (point: { xValue: number; marginValue: number }) => {
    const highAmount = point.xValue >= quadrant.amountSplit
    const highMargin = point.marginValue >= quadrant.marginSplit
    if (highAmount && highMargin) return '#059669'
    if (highAmount) return '#2563eb'
    if (highMargin) return '#d97706'
    return '#94a3b8'
  }
  const quadrantNameOf = (point: { xValue: number; marginValue: number }) => {
    const highAmount = point.xValue >= quadrant.amountSplit
    const highMargin = point.marginValue >= quadrant.marginSplit
    if (highAmount && highMargin) return '核心品类 · 高实收 · 高利润'
    if (highAmount) return '走量品类 · 高实收 · 低利润'
    if (highMargin) return '潜力品类 · 低实收 · 高利润'
    return '长尾品类 · 低实收 · 低利润'
  }

  const hoveredItem = pointsPlotted.find((item) => item.point.key === hoveredKey) ?? null
  const orderedPlotted = [...pointsPlotted].sort(
    (left, right) =>
      Number(left.point.key === hoveredKey) - Number(right.point.key === hoveredKey),
  )

  const summary = [
    { key: 'core', label: '核心品类', note: '高实收 · 高利润', className: 'text-emerald-700 bg-emerald-50' },
    { key: 'scale', label: '走量品类', note: '高实收 · 低利润', className: 'text-blue-700 bg-blue-50' },
    { key: 'potential', label: '潜力品类', note: '低实收 · 高利润', className: 'text-amber-700 bg-amber-50' },
    { key: 'longTail', label: '长尾品类', note: '低实收 · 低利润', className: 'text-slate-600 bg-slate-100' },
  ] as const

  return (
    <div className="p-5">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h3 className="text-base font-medium">{title}</h3>
          <p className="mt-0.5 text-sm text-muted-foreground">{subtitle}</p>
        </div>
        <span className="text-sm text-muted-foreground">
          有效样本 {maskCountText(hidden, quadrant.points.length)}
        </span>
      </div>
        {quadrant.points.length < 4 ? (
          <div className="py-12 text-center text-base text-muted-foreground">
            该板块有效品类不足 4 个，暂不绘制四象限
          </div>
        ) : hidden ? (
          <div className="h-[260px]">
            <HiddenBlock />
          </div>
        ) : (
          <div className="relative mx-auto w-full max-w-[1150px]">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="block h-auto w-full"
            role="img"
            aria-label="品类利润四象限散点图"
          >
            <rect
              x={splitX}
              y={padding.top}
              width={padding.left + plotWidth - splitX}
              height={Math.max(0, splitY - padding.top)}
              fill="#ecfdf5"
              opacity="0.55"
            />
            <rect
              x={padding.left}
              y={padding.top}
              width={Math.max(0, splitX - padding.left)}
              height={Math.max(0, splitY - padding.top)}
              fill="#fffbeb"
              opacity="0.55"
            />
            <rect
              x={splitX}
              y={splitY}
              width={padding.left + plotWidth - splitX}
              height={Math.max(0, padding.top + plotHeight - splitY)}
              fill="#eff6ff"
              opacity="0.55"
            />
            {yTicks.map((tick) => (
              <g key={`y-${tick.value}`}>
                <line
                  x1={padding.left}
                  x2={padding.left + plotWidth}
                  y1={tick.y}
                  y2={tick.y}
                  stroke="#e2e8f0"
                  strokeWidth="1"
                />
                <text
                  x={padding.left - 8}
                  y={tick.y + 3}
                  textAnchor="end"
                  fontSize="12"
                  fill="#64748b"
                >
                  {tick.value.toFixed(0)}%
                </text>
              </g>
            ))}
            {xTicks.map((tick) => (
              <g key={`x-${tick.x}`}>
                <line
                  x1={tick.x}
                  x2={tick.x}
                  y1={padding.top}
                  y2={padding.top + plotHeight}
                  stroke="#f1f5f9"
                  strokeWidth="1"
                />
                <text
                  x={tick.x}
                  y={padding.top + plotHeight + 16}
                  textAnchor="middle"
                  fontSize="12"
                  fill="#64748b"
                >
                  {formatCnyCompact(tick.value)}
                </text>
              </g>
            ))}
            <text
              x={splitX}
              y={padding.top + plotHeight + 16}
              textAnchor="middle"
              fontSize="12"
              fill="#475569"
            >
              {formatCnyCompact(Math.max(1, quadrant.amountSplit))}
            </text>
            <line
              x1={splitX}
              x2={splitX}
              y1={padding.top}
              y2={padding.top + plotHeight}
              stroke="#94a3b8"
              strokeDasharray="4 4"
            />
            <line
              x1={padding.left}
              x2={padding.left + plotWidth}
              y1={splitY}
              y2={splitY}
              stroke="#94a3b8"
              strokeDasharray="4 4"
            />
            <text x={padding.left + 6} y={padding.top + 14} fontSize="12" fill="#b45309">
              低实收 · 高利润
            </text>
            <text
              x={padding.left + plotWidth - 6}
              y={padding.top + 14}
              textAnchor="end"
              fontSize="12"
              fill="#047857"
            >
              高实收 · 高利润
            </text>
            <text
              x={padding.left + plotWidth - 6}
              y={padding.top + plotHeight - 8}
              textAnchor="end"
              fontSize="12"
              fill="#1d4ed8"
            >
              高实收 · 低利润
            </text>
            <text
              x={padding.left + 6}
              y={padding.top + plotHeight - 8}
              fontSize="12"
              fill="#64748b"
            >
              低实收 · 低利润
            </text>

            {pointsPlotted.map(({ point, cx, cy }) => {
              const layout = labelLayout.get(point.key)
              if (!layout) return null
              return (
                <text
                  key={`label-${point.key}`}
                  x={layout.x}
                  y={layout.y}
                  textAnchor={layout.anchor}
                  fontSize={labelFontSize}
                  fill="#475569"
                  stroke="#ffffff"
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                  paintOrder="stroke"
                  style={{ pointerEvents: 'none' }}
                >
                  {point.name}
                </text>
              )
            })}
            {orderedPlotted.map(({ point, radius, cx, cy }) => {
              const active = hoveredKey === point.key
              return (
                <g
                  key={point.key}
                  role="button"
                  tabIndex={0}
                  aria-label={`${point.name}，实收 ${money(point.received)}，利润 ${money(point.profit)}，利润率 ${percent(point.marginValue)}`}
                  className="cursor-pointer outline-none"
                  onMouseEnter={() => setHoveredKey(point.key)}
                  onMouseLeave={() =>
                    setHoveredKey((current) => (current === point.key ? null : current))
                  }
                  onFocus={() => setHoveredKey(point.key)}
                  onBlur={() =>
                    setHoveredKey((current) => (current === point.key ? null : current))
                  }
                >
                  <circle cx={cx} cy={cy} r={radius + 7} fill="transparent" />
                  <circle
                    cx={cx}
                    cy={cy}
                    r={active ? radius + 1 : radius}
                    fill={pointColor(point)}
                    fillOpacity={active ? 0.95 : 0.7}
                    stroke="#ffffff"
                    strokeWidth="1.2"
                  />
                </g>
              )
            })}
            <text
              x={padding.left + plotWidth / 2}
              y={height - 8}
              textAnchor="middle"
              fontSize="12"
              fill="#94a3b8"
            >
              品类实收（元，对数刻度）
            </text>
          </svg>
          {hoveredItem && (
            <div
              className="pointer-events-none absolute z-10 w-max max-w-[230px] rounded-lg border bg-card px-3 py-2 text-sm shadow-lg"
              style={{
                left: `${Math.min(82, Math.max(18, (hoveredItem.cx / width) * 100))}%`,
                top: `${(hoveredItem.cy / height) * 100}%`,
                transform: 'translate(-50%, calc(-100% - 10px))',
              }}
            >
              <div className="flex items-center gap-1.5 font-medium">
                <i
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: pointColor(hoveredItem.point) }}
                />
                <span className="break-words">{hoveredItem.point.name}</span>
              </div>
              <div className="mt-1.5 space-y-0.5 tabular-nums text-muted-foreground">
                <div className="flex justify-between gap-4">
                  <span>实收</span>
                  <span className="font-medium text-foreground">
                    {money(hoveredItem.point.received)}
                  </span>
                </div>
                <div className="flex justify-between gap-4">
                  <span>利润</span>
                  <span className="font-medium text-foreground">
                    {money(hoveredItem.point.profit)}
                  </span>
                </div>
                <div className="flex justify-between gap-4">
                  <span>利润率</span>
                  <span className={`font-medium ${marginClass(hoveredItem.point.marginValue)}`}>
                    {percent(hoveredItem.point.marginValue)}
                  </span>
                </div>
              </div>
              <div className="mt-1 text-[13px] text-muted-foreground">
                {quadrantNameOf(hoveredItem.point)}
              </div>
            </div>
          )}
          </div>
        )}
        <p className="mt-1 text-[13px] text-muted-foreground">
          横轴以实收中位数为界分成左右等宽两段、各自按对数刻度展开，避免小单品类把大单品类挤在右侧一角；纵轴按 P5–P95 展示（样本较少时不裁剪），超出范围的品类贴边绘制；悬停圆点可查看实收、利润与真实利润率。
        </p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {summary.map((item) => (
            <div key={item.key} className={`rounded-lg px-3 py-2 ${item.className}`}>
              <div className="flex items-center justify-between text-sm font-medium">
                <span>{item.label}</span>
                <span className="tabular-nums">
                  {maskCountText(hidden, quadrant.counts[item.key])}
                </span>
              </div>
              <div className="mt-0.5 text-[13px] opacity-75">{item.note}</div>
            </div>
          ))}
        </div>
        {quadrant.excludedCount > 0 && (
          <p className="mt-2 text-sm text-muted-foreground">
            另有 {maskCountText(hidden, quadrant.excludedCount)} 个品类因实收为 0 未纳入散点图。
          </p>
        )}
    </div>
  )
}

function QuadrantPanel({
  customQuadrant,
  stockQuadrant,
  hidden,
}: {
  customQuadrant: ProductCategoryQuadrant
  stockQuadrant: ProductCategoryQuadrant
  hidden: boolean
}) {
  return (
    <section className="rounded-xl border bg-card">
      <div className="border-b px-5 py-3">
        <h2 className="text-base font-medium">品类利润四象限（分板块）</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          定制与现货各自独立分界：横轴为板块内品类实收（对数），纵轴为板块内订单利润率，取板块内实收中位数与整体加权利润率
        </p>
      </div>
      <div className="divide-y">
        <QuadrantChart
          title={SHIPPING_GROUPS.custom.label}
          subtitle={`${SHIPPING_GROUPS.custom.note} · 板块内独立计算分界线`}
          quadrant={customQuadrant}
          hidden={hidden}
        />
        <QuadrantChart
          title={SHIPPING_GROUPS.stock.label}
          subtitle={`${SHIPPING_GROUPS.stock.note} · 板块内独立计算分界线`}
          quadrant={stockQuadrant}
          hidden={hidden}
        />
      </div>
      <p className="border-t px-5 py-3 text-[13px] text-muted-foreground">
        外采、未分类及「其他」「其他费用」不计入这两张图；板块划分不受上方发货分类筛选影响。
      </p>
    </section>
  )
}

export function ProductProfitPreview({
  initialRows,
  initialYear,
  initialMonthCodes,
  currentYear,
}: {
  initialRows: BusinessOrderProfitRow[]
  initialYear: string
  initialMonthCodes: string[]
  currentYear: string
}) {
  const [dataVisible, setDataVisible] = useState(false)
  const hidden = !dataVisible
  const [lineFilter, setLineFilter] = useState<CustomerBusinessLine | 'all'>('all')
  const [shippingFilter, setShippingFilter] = useState<ShippingCategoryKey | 'all'>('all')
  const range: ProfitRange = useMemo(
    () => ({
      year: initialYear,
      monthCodes: initialMonthCodes,
      periods:
        initialMonthCodes.length === 0
          ? Array.from({ length: 12 }, (_, index) => `${initialYear}-${String(index + 1).padStart(2, '0')}`)
          : initialMonthCodes.map((code) => `${initialYear}-${code}`),
      label: profitRangeLabel(initialYear, initialMonthCodes),
      isFullYear: initialMonthCodes.length === 0,
    }),
    [initialYear, initialMonthCodes],
  )
  const lineRows = useMemo(
    () => filterRowsByBusinessLine(initialRows, lineFilter),
    [initialRows, lineFilter],
  )
  const shippingTotals = useMemo(() => summarizeShippingCategories(lineRows), [lineRows])
  const shippingRows = useMemo(
    () => filterRowsByShippingCategory(lineRows, shippingFilter),
    [lineRows, shippingFilter],
  )
  const analysis = useMemo(
    () => buildProductCategoryProfitAnalysis(shippingRows),
    [shippingRows],
  )
  const customQuadrant = useMemo(
    () =>
      buildProductCategoryProfitAnalysis(
        filterRowsForCategoryQuadrant(filterRowsByShippingGroup(lineRows, 'custom')),
      ).quadrant,
    [lineRows],
  )
  const stockQuadrant = useMemo(
    () =>
      buildProductCategoryProfitAnalysis(
        filterRowsForCategoryQuadrant(filterRowsByShippingGroup(lineRows, 'stock')),
      ).quadrant,
    [lineRows],
  )
  const shippingColumns = useMemo(
    () =>
      shippingTotals.filter(
        (slice) => slice.lineCount > 0 && slice.key !== 'uncategorized',
      ),
    [shippingTotals],
  )
  const businessLines = useMemo(
    () => summarizeCustomerBusinessLines(initialRows),
    [initialRows],
  )
  const allOrderCount = useMemo(
    () => new Set(initialRows.map((row) => row.order_id)).size,
    [initialRows],
  )
  const lineLabel =
    lineFilter === 'all' ? '全部业务线' : lineFilter === 'cn' ? '1688' : '国际站'
  const shippingLabel =
    shippingFilter === 'all'
      ? '全部发货分类'
      : SHIPPING_CATEGORY_OPTIONS.find((item) => item.key === shippingFilter)?.label ??
        '全部发货分类'

  const selectLine = (value: CustomerBusinessLine | 'all') => {
    setLineFilter(value)
    setShippingFilter('all')
  }
  const toggleShipping = (key: ShippingCategoryKey) => {
    setShippingFilter((current) => (current === key ? 'all' : key))
  }

  return (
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
            <div className="inline-flex rounded-full bg-primary/10 px-2.5 py-1 text-sm font-semibold text-primary">
              利润分析 · 品类维度
            </div>
            <span className="rounded-full border px-2 py-0.5 text-[13px] text-muted-foreground">
              只读预览
            </span>
            <Link
              href="/finance/profit"
              className="inline-flex items-center gap-1 text-sm text-primary hover:underline"
            >
              <ArrowLeft className="h-3 w-3" />
              返回利润核算
            </Link>
          </div>
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">产品品类利润分布</h1>
            <p className="mt-1 max-w-3xl text-base leading-6 text-muted-foreground">
              沿用利润核算口径，按产品品类（产品分组）汇总已双结清商品行的实收与订单利润，并在品类内区分
              现货 / 现货样品 / 定制打样 / 定制 / 外采 等发货分类；支持按订单币种区分 1688（人民币订单）与
              国际站（美元订单）。金额统一折算为人民币。
            </p>
          </div>
        </div>
      </section>

      <ProfitRangeFilter
        year={initialYear}
        monthCodes={initialMonthCodes}
        yearOptions={profitYearOptions(currentYear, initialYear)}
        basePath="/finance/profit/products"
      />

      <section className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-xl border bg-card px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <div className="flex items-center gap-3">
            <span className="text-sm font-medium text-muted-foreground">业务线</span>
            <div className="inline-flex rounded-lg border bg-muted/40 p-0.5" role="group" aria-label="按业务线筛选">
              {([
                ['all', '全部', allOrderCount],
                ['cn', '1688', businessLines[0]?.orderCount ?? 0],
                ['intl', '国际站', businessLines[1]?.orderCount ?? 0],
              ] as const).map(([value, label, count]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => selectLine(value)}
                  aria-pressed={lineFilter === value}
                  className={`rounded-md px-3 py-1 text-sm font-medium transition-colors ${
                    lineFilter === value
                      ? 'bg-background text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {label}
                  <span className="ml-1 text-[13px] font-normal tabular-nums text-muted-foreground">
                    {maskCountText(hidden, count)}
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-sm font-medium text-muted-foreground">发货分类</span>
            <div className="inline-flex flex-wrap gap-1" role="group" aria-label="按发货分类筛选">
              <button
                type="button"
                onClick={() => setShippingFilter('all')}
                aria-pressed={shippingFilter === 'all'}
                className={`rounded-md border px-2 py-1 text-sm font-medium transition-colors ${
                  shippingFilter === 'all'
                    ? 'border-primary/40 bg-primary/[0.06] text-primary'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
              >
                全部
              </button>
              {shippingTotals
                .filter((slice) => slice.lineCount > 0)
                .map((slice) => (
                  <button
                    key={slice.key}
                    type="button"
                    onClick={() => toggleShipping(slice.key)}
                    aria-pressed={shippingFilter === slice.key}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-sm font-medium transition-colors ${
                      shippingFilter === slice.key
                        ? 'border-primary/40 bg-primary/[0.06] text-primary'
                        : 'border-transparent text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <i
                      className="h-1.5 w-1.5 rounded-sm"
                      style={{ backgroundColor: SHIPPING_COLORS[slice.key] }}
                    />
                    {slice.label}
                    <span className="text-[13px] font-normal tabular-nums opacity-75">
                      {maskCountText(hidden, slice.lineCount)}
                    </span>
                  </button>
                ))}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-muted-foreground">
          {businessLines.map((item) => (
            <span key={item.line} className="tabular-nums">
              <span className="font-medium text-foreground">{item.label}</span>
              {' '}实收 {maskMoneyText(hidden, money(item.received))}
              {' · '}利润 {maskMoneyText(hidden, money(item.profit))}
              {' · '}利润率 {maskPercentText(hidden, percent(item.margin))}
            </span>
          ))}
        </div>
      </section>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric
          label="品类订单利润"
          value={maskMoneyText(hidden, money(analysis.totals.profit))}
          accent
          note={
            <>
              整体加权利润率 {maskPercentText(hidden, percent(analysis.totals.margin))} ·{' '}
              {range.label} · {lineLabel} · {shippingLabel}
            </>
          }
        />
        <Metric
          label="实收总额"
          value={maskMoneyText(hidden, money(analysis.totals.received))}
          note={`${maskCountText(hidden, analysis.totals.lineCount)} 条已双结清商品行 · 覆盖 ${
            shippingFilter === 'all'
              ? maskCountText(hidden, shippingColumns.length)
              : '1'
          } 个发货分类`}
        />
        <Metric
          label="成交品类 / 订单"
          value={`${maskCountText(hidden, analysis.totals.categoryCount)} / ${maskCountText(hidden, analysis.totals.orderCount)}`}
          note={`含 ${maskCountText(hidden, analysis.totals.productCount)} 个 SKU（按 SKU 归集，无 SKU 按名称）`}
        />
        <Metric
          label="TOP1 品类利润占比"
          value={
            analysis.topCategorySay
              ? maskPercentText(hidden, percent(analysis.topCategorySay.profitShare))
              : '—'
          }
          note={
            analysis.topCategorySay
              ? `按实收排序 · ${analysis.topCategorySay.name} · 实收占比 ${maskPercentText(hidden, percent(analysis.topCategorySay.receivedShare))}`
              : '所选范围暂无品类'
          }
        />
      </div>

      <CategoryShippingPivot
        analysis={analysis}
        shippingColumns={shippingTotals}
        hidden={hidden}
      />

      <div className="grid gap-4 xl:grid-cols-[1.35fr_1fr]">
        <TopCategoryPanel
          analysis={analysis}
          shippingColumns={shippingColumns}
          hidden={hidden}
        />
        <ShippingStructurePanel
          slices={shippingTotals}
          active={shippingFilter}
          onSelect={toggleShipping}
          hidden={hidden}
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <ConcentrationPanel analysis={analysis} hidden={hidden} />
        <MarginBucketPanel analysis={analysis} hidden={hidden} />
      </div>

      <QuadrantPanel
        customQuadrant={customQuadrant}
        stockQuadrant={stockQuadrant}
        hidden={hidden}
      />

      <section className="rounded-xl border border-dashed bg-muted/20 px-5 py-4 text-sm leading-6 text-muted-foreground">
        <p>
          <b className="font-medium text-foreground">口径说明：</b>
          仅统计订单未作废、商品行已完成成本结清和提成结清（确认状态）的记录；美元订单还需已填写结清汇率，金额统一折算为人民币。
          业务线按订单原始币种区分：人民币订单归入 1688，美元订单归入 国际站，切换业务线后各区块按该业务线重新聚合。
        </p>
        <p className="mt-1">
          产品品类与业绩页 / 已结算订单一致：普通产品取产品库分组，定制产品取该定制产品最新版本的分组，未分组归入
          「(未分类)」。发货分类取商品行结清时的发货分类（现货 / 现货样品 / 定制打样 / 定制 / 外采），未填写归入
          「未分类」。品类集中度按实收降序累计；四象限以品类实收中位数和整体加权利润率为分界；利润率分布按品类利润率分为
          「亏损 / 0–10% / 10–20% / 20–30% / ≥30%」五档。本页为只读聚合，不写回任何数据。
        </p>
      </section>
    </div>
  )
}
