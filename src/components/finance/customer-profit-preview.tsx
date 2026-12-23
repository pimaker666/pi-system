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
import { formatCnyCompact } from '@/lib/customer-profit-analysis'
import { CountryFlag } from '@/components/shared/country-flag'
import { formatCountryName } from '@/lib/country-flags'
import {
  UNKNOWN_COUNTRY_LABEL,
  type CustomerCountryProfit,
} from '@/lib/customer-country-analysis'
import type {
  BusinessLineViewKey,
  CustomerCountryAnalysisView,
  CustomerProfitAnalysisView,
  CustomerQuadrantPointView,
} from '@/lib/customer-profit-view'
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

const HIDDEN_BAR_STYLE = {
  backgroundImage:
    'repeating-linear-gradient(135deg, #eef2f7 0, #eef2f7 8px, #e5eaf2 8px, #e5eaf2 16px)',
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
      style={{
        backgroundImage:
          'repeating-linear-gradient(135deg, #eef2f7 0, #eef2f7 10px, #e5eaf2 10px, #e5eaf2 20px)',
      }}
    >
      {label}
    </div>
  )
}

function Top10Panel({
  analysis,
  hidden,
}: {
  analysis: CustomerProfitAnalysisView
  hidden: boolean
}) {
  const customers = analysis.topCustomers
  const maxReceived = customers[0]?.received ?? 0
  return (
    <section className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3">
        <div>
          <h2 className="text-base font-medium">客户实收 vs 订单利润 TOP10</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">按客户实收降序 · 利润率为订单利润 / 实收</p>
        </div>
        <div className="flex items-center gap-3 text-sm text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <i className="h-2 w-2 rounded-sm bg-blue-500" />
            实收
          </span>
          <span className="inline-flex items-center gap-1.5">
            <i className="h-2 w-2 rounded-sm bg-emerald-500" />
            订单利润
          </span>
        </div>
      </div>
      <div className="space-y-3 p-5">
        {customers.length === 0 && (
          <div className="py-8 text-center text-base text-muted-foreground">所选范围暂无已双结清商品行</div>
        )}
        {customers.map((customer, index) => {
          const receivedWidth = maxReceived > 0 ? (customer.received / maxReceived) * 100 : 0
          const profitWidth =
            maxReceived > 0 ? Math.min(100, (Math.abs(customer.profit) / maxReceived) * 100) : 0
          return (
            <div key={customer.key} className="space-y-1.5">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-base">
                <span className="w-5 shrink-0 text-sm tabular-nums text-muted-foreground">
                  {index + 1}
                </span>
                <span className="flex min-w-0 flex-1 items-center gap-1.5">
                  <CountryFlag country={customer.country} />
                  <span className="min-w-0 truncate font-medium" title={customer.name}>
                    {customer.name}
                  </span>
                  <span className="shrink-0 text-[13px] font-normal text-muted-foreground">
                    {customer.country ? formatCountryName(customer.country) : UNKNOWN_COUNTRY_LABEL}
                  </span>
                </span>
                <span className="text-sm tabular-nums text-muted-foreground">
                  实收 {maskMoneyText(hidden, money(customer.received))}
                </span>
                <span className="text-sm tabular-nums text-muted-foreground">
                  利润 {maskMoneyText(hidden, money(customer.profit))}
                </span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[13px] font-medium tabular-nums ${marginClass(customer.margin)} ${marginPillClass(customer.margin)}`}
                >
                  {maskPercentText(hidden, percent(customer.margin))}
                </span>
              </div>
              {hidden ? (
                <div
                  className="h-5 rounded"
                  style={{
                    backgroundImage:
                      'repeating-linear-gradient(135deg, #eef2f7 0, #eef2f7 8px, #e5eaf2 8px, #e5eaf2 16px)',
                  }}
                />
              ) : (
                <div className="space-y-1">
                  <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full rounded-full bg-blue-500"
                      style={{ width: `${Math.max(0, Math.min(100, receivedWidth))}%` }}
                    />
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-slate-100">
                    <div
                      className={`h-full rounded-full ${customer.profit >= 0 ? 'bg-emerald-500' : 'bg-rose-500'}`}
                      style={{ width: `${profitWidth}%` }}
                    />
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}

function ConcentrationPanel({
  analysis,
  hidden,
}: {
  analysis: CustomerProfitAnalysisView
  hidden: boolean
}) {
  return (
    <section className="rounded-xl border bg-card">
      <div className="border-b px-5 py-3">
        <h2 className="text-base font-medium">客户集中度</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          按实收排名分段 · 各段占比互不叠加 · 共 {maskCountText(hidden, analysis.totals.customerCount)} 位客户
        </p>
      </div>
      <div className="space-y-3 p-5">
        {analysis.concentration.map((row) => (
          <div key={row.label} className="grid grid-cols-[84px_1fr] items-center gap-3">
            <div className="text-sm text-muted-foreground">
              <div className="font-medium text-foreground">{row.label}</div>
              <div>{maskCountText(hidden, row.count)} 家</div>
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="w-7 shrink-0 text-[13px] text-blue-600">实收</span>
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
                <span className="w-14 text-right text-sm font-medium tabular-nums text-blue-600">
                  {maskPercentText(hidden, percent(row.receivedShare))}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-7 shrink-0 text-[13px] text-emerald-600">利润</span>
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
                <span
                  className={`w-14 text-right text-sm font-medium tabular-nums ${row.profit >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}
                >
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
        <Top5CustomerTable analysis={analysis} hidden={hidden} />
      </div>
    </section>
  )
}

function Top5CustomerTable({
  analysis,
  hidden,
}: {
  analysis: CustomerProfitAnalysisView
  hidden: boolean
}) {
  const customers = analysis.topCustomers.slice(0, 5)
  return (
    <div className="border-t pt-3">
      <div className="mb-1.5 flex items-baseline justify-between">
        <h3 className="text-sm font-medium">TOP5 客户明细</h3>
        <span className="text-[13px] text-muted-foreground">按实收降序</span>
      </div>
      {customers.length === 0 ? (
        <p className="py-3 text-center text-sm text-muted-foreground">所选范围暂无客户</p>
      ) : (
        <table className="w-full table-fixed text-sm">
          <colgroup>
            <col className="w-5" />
            <col />
            <col className="w-[96px]" />
            <col className="w-[88px]" />
            <col className="w-[60px]" />
          </colgroup>
          <thead>
            <tr className="text-[13px] text-muted-foreground">
              <th className="pb-1.5 text-left font-normal">#</th>
              <th className="pb-1.5 text-left font-normal">客户</th>
              <th className="pb-1.5 text-right font-normal">实收</th>
              <th className="pb-1.5 text-right font-normal">利润</th>
              <th className="pb-1.5 text-right font-normal">利润率</th>
            </tr>
          </thead>
          <tbody>
            {customers.map((customer, index) => (
              <tr key={customer.key} className="border-t border-border/60">
                <td className="py-1.5 pr-1 tabular-nums text-muted-foreground">{index + 1}</td>
                <td className="min-w-0 py-1.5 pr-2 align-top">
                  <div className="flex items-center gap-1.5">
                    <CountryFlag country={customer.country} />
                    <span className="min-w-0 truncate font-medium" title={customer.name}>
                      {customer.name}
                    </span>
                  </div>
                  <div className="mt-0.5 truncate text-[12px] font-normal text-muted-foreground">
                    {customer.country ? formatCountryName(customer.country) : UNKNOWN_COUNTRY_LABEL}
                  </div>
                </td>
                <td className="whitespace-nowrap py-1.5 text-right tabular-nums text-muted-foreground">
                  {maskMoneyText(hidden, money(customer.received))}
                </td>
                <td
                  className={`whitespace-nowrap py-1.5 text-right tabular-nums ${
                    customer.profit < 0 ? 'text-rose-600' : 'text-muted-foreground'
                  }`}
                >
                  {maskMoneyText(hidden, money(customer.profit))}
                </td>
                <td
                  className={`whitespace-nowrap py-1.5 text-right font-medium tabular-nums ${marginClass(customer.margin)}`}
                >
                  {maskPercentText(hidden, percent(customer.margin))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

function CountryDetailPanel({
  analysis,
  hidden,
}: {
  analysis: CustomerCountryAnalysisView
  hidden: boolean
}) {
  const top = analysis.namedCountries.slice(0, 8)
  const rest = analysis.namedCountries.slice(8)
  const restReceived = rest.reduce((sum, item) => sum + item.received, 0)
  const restProfit = rest.reduce((sum, item) => sum + item.profit, 0)
  const restEntry: CustomerCountryProfit | null =
    rest.length > 0
      ? {
          key: 'rest',
          name: `其他 ${rest.length} 个国家`,
          country: null,
          received: restReceived,
          profit: restProfit,
          margin: restReceived > 0 ? (restProfit / restReceived) * 100 : null,
          customerCount: rest.reduce((sum, item) => sum + item.customerCount, 0),
          orderCount: rest.reduce((sum, item) => sum + item.orderCount, 0),
          lineCount: rest.reduce((sum, item) => sum + item.lineCount, 0),
          receivedShare: analysis.totals.received > 0 ? (restReceived / analysis.totals.received) * 100 : 0,
          profitShare: analysis.totals.profit !== 0 ? (restProfit / analysis.totals.profit) * 100 : 0,
        }
      : null
  const rows: Array<CustomerCountryProfit & { rank: number | null }> = [
    ...top.map((item, index) => ({ ...item, rank: index + 1 })),
    ...(restEntry ? [{ ...restEntry, rank: null }] : []),
    ...(analysis.unknownCountry ? [{ ...analysis.unknownCountry, rank: null }] : []),
  ]
  return (
    <section className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3">
        <div>
          <h2 className="text-base font-medium">国家 / 地区明细</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            按客户档案当前国家归集 · 实收占比以本页全部实收为分母
          </p>
        </div>
        <span className="text-sm text-muted-foreground">
          覆盖 {maskCountText(hidden, analysis.totals.countryCount)} 个国家/地区
        </span>
      </div>
      <div className="overflow-x-auto p-5">
        {rows.length === 0 ? (
          <div className="py-8 text-center text-base text-muted-foreground">所选范围暂无客户国家</div>
        ) : (
          <table className="w-full min-w-[660px] text-sm">
            <thead>
              <tr className="text-[13px] text-muted-foreground">
                <th className="w-6 pb-2 text-left font-normal">#</th>
                <th className="pb-2 text-left font-normal">国家 / 地区</th>
                <th className="w-14 pb-2 text-right font-normal">客户</th>
                <th className="w-24 pb-2 text-right font-normal">实收</th>
                <th className="w-16 pb-2 text-right font-normal">实收占比</th>
                <th className="w-24 pb-2 text-right font-normal">利润</th>
                <th className="w-16 pb-2 text-right font-normal">利润率</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => (
                <tr key={item.key} className="border-t border-border/60">
                  <td className="py-2 pr-1 tabular-nums text-muted-foreground">{item.rank ?? '·'}</td>
                  <td className="py-2 pr-2">
                    <div className="flex items-center gap-1.5">
                      <CountryFlag country={item.country} />
                      <span className="font-medium">{item.name}</span>
                    </div>
                  </td>
                  <td className="py-2 text-right tabular-nums text-muted-foreground">
                    {maskCountText(hidden, item.customerCount)}
                  </td>
                  <td className="py-2 text-right tabular-nums">
                    {maskMoneyText(hidden, money(item.received))}
                  </td>
                  <td className="py-2 text-right tabular-nums text-muted-foreground">
                    {maskPercentText(hidden, percent(item.receivedShare))}
                  </td>
                  <td
                    className={`py-2 text-right tabular-nums ${
                      item.profit < 0 ? 'text-rose-600' : 'text-muted-foreground'
                    }`}
                  >
                    {maskMoneyText(hidden, money(item.profit))}
                  </td>
                  <td className="py-2 text-right">
                    <span
                      className={`inline-flex rounded-full px-1.5 py-0.5 font-medium tabular-nums ${marginClass(item.margin)} ${marginPillClass(item.margin)}`}
                    >
                      {maskPercentText(hidden, percent(item.margin))}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t">
                <td />
                <td className="py-2 pr-2 font-medium">合计</td>
                <td className="py-2 text-right tabular-nums text-muted-foreground">
                  {maskCountText(hidden, analysis.totals.customerCount)}
                </td>
                <td className="py-2 text-right font-medium tabular-nums">
                  {maskMoneyText(hidden, money(analysis.totals.received))}
                </td>
                <td className="py-2 text-right tabular-nums text-muted-foreground">100.0%</td>
                <td className="py-2 text-right font-medium tabular-nums">
                  {maskMoneyText(hidden, money(analysis.totals.profit))}
                </td>
                <td className="py-2 text-right">
                  <span
                    className={`inline-flex rounded-full px-1.5 py-0.5 font-medium tabular-nums ${marginClass(analysis.totals.margin)} ${marginPillClass(analysis.totals.margin)}`}
                  >
                    {maskPercentText(hidden, percent(analysis.totals.margin))}
                  </span>
                </td>
              </tr>
            </tfoot>
          </table>
        )}
      </div>
    </section>
  )
}

function CountryInsightPanel({
  analysis,
  hidden,
}: {
  analysis: CustomerCountryAnalysisView
  hidden: boolean
}) {
  const {
    topCountry,
    bestMarginCountry,
    weakestMarginCountry,
    unknownCountry,
    comparableCountries,
    lossCountries,
    namedCountries,
  } = analysis
  const shareGap =
    topCountry && topCountry.profitShare !== 0
      ? topCountry.profitShare - topCountry.receivedShare
      : 0
  const topThree = namedCountries.slice(0, 3)
  const restCountries = namedCountries.slice(3)
  const restReceived = restCountries.reduce((sum, item) => sum + item.received, 0)
  const restReceivedShare =
    analysis.totals.received > 0 ? (restReceived / analysis.totals.received) * 100 : 0
  const maxTopShare = topThree[0]?.receivedShare ?? 0
  const overallMargin = analysis.totals.margin
  const lossTotal = lossCountries.reduce((sum, item) => sum + item.profit, 0)
  const concentrationLabel = topCountry
    ? topCountry.receivedShare >= 50
      ? '高度集中'
      : topCountry.receivedShare >= 30
        ? '中度集中'
        : '较为分散'
    : null
  const deltaText = (value: number) =>
    hidden ? '•••' : `${value >= 0 ? '+' : ''}${value.toFixed(1)} 个百分点`
  return (
    <section className="rounded-xl border bg-card">
      <div className="border-b px-5 py-3">
        <h2 className="text-base font-medium">国家分析要点</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">市场集中度、利润效率与数据缺口</p>
      </div>
      <div className="space-y-3 p-5 text-sm">
        {topCountry ? (
          <div className="rounded-lg bg-muted/50 px-3 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[13px] text-muted-foreground">TOP1 市场</div>
              {concentrationLabel && !hidden && (
                <span className="rounded-full bg-background px-2 py-0.5 text-[13px] font-medium text-muted-foreground">
                  {concentrationLabel}
                </span>
              )}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1">
              <CountryFlag country={topCountry.country} />
              <span className="text-base font-medium">{topCountry.name}</span>
              <span className="text-muted-foreground">
                实收占比 {maskPercentText(hidden, percent(topCountry.receivedShare))} · 利润占比{' '}
                {maskPercentText(hidden, percent(topCountry.profitShare))}
              </span>
            </div>
            <div className="mt-1 text-[13px] text-muted-foreground">
              {maskCountText(hidden, topCountry.customerCount)} 位客户 ·{' '}
              {maskCountText(hidden, topCountry.orderCount)} 笔订单 · 利润率{' '}
              <span className={`font-medium ${marginClass(topCountry.margin)}`}>
                {maskPercentText(hidden, percent(topCountry.margin))}
              </span>
            </div>
          </div>
        ) : (
          <p className="text-muted-foreground">所选范围暂无已填写国家的客户。</p>
        )}

        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-lg border px-3 py-2">
            <div className="text-[13px] text-muted-foreground">覆盖国家/地区</div>
            <div className="mt-0.5 text-lg font-semibold tabular-nums">
              {maskCountText(hidden, analysis.totals.countryCount)}
            </div>
          </div>
          <div className="rounded-lg border px-3 py-2">
            <div className="text-[13px] text-muted-foreground">TOP3 实收占比</div>
            <div className="mt-0.5 text-lg font-semibold tabular-nums">
              {maskPercentText(hidden, percent(analysis.topThreeReceivedShare))}
            </div>
          </div>
          <div className="rounded-lg border px-3 py-2">
            <div className="text-[13px] text-muted-foreground">
              其余 {maskCountText(hidden, restCountries.length)} 国实收占比
            </div>
            <div className="mt-0.5 text-lg font-semibold tabular-nums">
              {maskPercentText(hidden, percent(restReceivedShare))}
            </div>
          </div>
          <div className="rounded-lg border px-3 py-2">
            <div className="text-[13px] text-muted-foreground">亏损国家</div>
            <div
              className={`mt-0.5 text-lg font-semibold tabular-nums ${
                lossCountries.length > 0 ? 'text-rose-600' : ''
              }`}
            >
              {maskCountText(hidden, lossCountries.length)} 个
            </div>
          </div>
        </div>

        {topThree.length > 0 && (
          <div className="rounded-lg border px-3 py-2">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="text-[13px] text-muted-foreground">TOP3 市场构成</span>
              <span className="text-[13px] text-muted-foreground">
                合计实收占比 {maskPercentText(hidden, percent(analysis.topThreeReceivedShare))}
              </span>
            </div>
            <div className="mt-2 space-y-2">
              {topThree.map((item, index) => (
                <div key={item.key} className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      <span className="w-3 shrink-0 text-[13px] tabular-nums text-muted-foreground">
                        {index + 1}
                      </span>
                      <CountryFlag country={item.country} />
                      <span className="min-w-0 break-words font-medium">{item.name}</span>
                    </span>
                    <span className="text-[13px] tabular-nums text-muted-foreground">
                      实收占比 {maskPercentText(hidden, percent(item.receivedShare))} · 利润率{' '}
                      <span className={`font-medium ${marginClass(item.margin)}`}>
                        {maskPercentText(hidden, percent(item.margin))}
                      </span>
                    </span>
                  </div>
                  <div
                    className="h-1.5 overflow-hidden rounded-full bg-slate-100"
                    style={hidden ? HIDDEN_BAR_STYLE : undefined}
                  >
                    {!hidden && (
                      <div
                        className="h-full rounded-full bg-blue-500"
                        style={{
                          width: `${maxTopShare > 0 ? Math.max(0, Math.min(100, (item.receivedShare / maxTopShare) * 100)) : 0}%`,
                        }}
                      />
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="rounded-lg border px-3 py-2">
          <div className="flex flex-wrap items-baseline justify-between gap-x-2">
            <span className="text-[13px] text-muted-foreground">
              利润效率（实收占比 ≥ 5% 的国家）
            </span>
            {overallMargin !== null && (
              <span className="text-[13px] text-muted-foreground">
                整体 {maskPercentText(hidden, percent(overallMargin))}
              </span>
            )}
          </div>
          {comparableCountries.length > 0 ? (
            <div className="mt-1.5 space-y-1">
              {comparableCountries.map((item) => {
                const gap =
                  overallMargin === null || item.margin === null
                    ? null
                    : item.margin - overallMargin
                return (
                  <div key={item.key} className="flex items-center justify-between gap-2">
                    <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
                      <CountryFlag country={item.country} />
                      <span className="min-w-0 break-words">{item.name}</span>
                      {item.key === bestMarginCountry?.key && (
                        <span className="shrink-0 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[12px] font-medium text-emerald-700">
                          最高
                        </span>
                      )}
                      {item.key === weakestMarginCountry?.key && (
                        <span className="shrink-0 rounded-full bg-amber-50 px-1.5 py-0.5 text-[12px] font-medium text-amber-700">
                          最低
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 text-right tabular-nums">
                      <span className={`font-medium ${marginClass(item.margin)}`}>
                        {maskPercentText(hidden, percent(item.margin))}
                      </span>
                      {gap !== null && (
                        <span
                          className={`ml-1.5 text-[13px] ${
                            gap >= 0 ? 'text-emerald-600' : 'text-amber-600'
                          }`}
                        >
                          {deltaText(gap)}
                        </span>
                      )}
                    </span>
                  </div>
                )
              })}
              {comparableCountries.length === 1 && (
                <p className="text-[13px] text-muted-foreground">
                  仅有 1 个国家实收占比 ≥ 5%，暂不判定最高/最低。
                </p>
              )}
            </div>
          ) : (
            <p className="mt-1.5 text-[13px] text-muted-foreground">
              暂无实收占比 ≥ 5% 的可比国家，暂不比较国家间利润率。
            </p>
          )}
        </div>

        {lossCountries.length > 0 && (
          <div className="rounded-lg border border-rose-200 bg-rose-50/60 px-3 py-2">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="text-[13px] font-medium text-rose-700">
                亏损国家 {maskCountText(hidden, lossCountries.length)} 个
              </span>
              <span className="text-[13px] text-rose-700">
                合计亏损 {maskMoneyText(hidden, money(lossTotal))}
              </span>
            </div>
            <div className="mt-1 space-y-1">
              {lossCountries.slice(0, 3).map((item) => (
                <div
                  key={item.key}
                  className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[13px]"
                >
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <CountryFlag country={item.country} />
                    <span className="min-w-0 break-words">{item.name}</span>
                  </span>
                  <span className="tabular-nums text-rose-700">
                    {maskMoneyText(hidden, money(item.profit))} · 实收占比{' '}
                    {maskPercentText(hidden, percent(item.receivedShare))}
                  </span>
                </div>
              ))}
              {lossCountries.length > 3 && (
                <p className="text-[13px] text-rose-700">
                  另有 {maskCountText(hidden, lossCountries.length - 3)} 个国家亏损，明细见上表。
                </p>
              )}
            </div>
          </div>
        )}

        <div
          className={`rounded-lg border px-3 py-2 ${
            unknownCountry ? 'border-amber-200 bg-amber-50/50' : ''
          }`}
        >
          <div className="text-[13px] text-muted-foreground">数据缺口</div>
          {unknownCountry ? (
            <>
              <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1">
                <CountryFlag country={null} />
                <span className="text-base font-medium">{UNKNOWN_COUNTRY_LABEL}</span>
                <span className="text-muted-foreground">
                  {maskCountText(hidden, unknownCountry.customerCount)} 位客户 ·{' '}
                  {maskCountText(hidden, unknownCountry.orderCount)} 笔订单
                </span>
              </div>
              <div className="mt-1 text-[13px] text-muted-foreground">
                实收占比 {maskPercentText(hidden, percent(unknownCountry.receivedShare))} · 利润占比{' '}
                {maskPercentText(hidden, percent(unknownCountry.profitShare))} · 利润率{' '}
                <span className={`font-medium ${marginClass(unknownCountry.margin)}`}>
                  {maskPercentText(hidden, percent(unknownCountry.margin))}
                </span>
              </div>
            </>
          ) : (
            <p className="mt-1 text-[13px] text-muted-foreground">
              客户国家信息完整，没有未填写国家的记录。
            </p>
          )}
        </div>

        {topCountry && (
          <p className="leading-5 text-muted-foreground">
            {shareGap < -0.5
              ? `${topCountry.name} 的利润占比比实收占比低 ${Math.abs(shareGap).toFixed(1)} 个百分点，利润更多由其他国家/地区贡献。`
              : shareGap > 0.5
                ? `${topCountry.name} 的利润占比比实收占比高 ${shareGap.toFixed(1)} 个百分点，是更赚钱的市场。`
                : `${topCountry.name} 的实收与利润贡献基本匹配。`}
            {hidden ? '' : concentrationLabel && ` 头部市场${concentrationLabel}。`}
          </p>
        )}
      </div>
    </section>
  )
}

function QuadrantPanel({
  analysis,
  hidden,
}: {
  analysis: CustomerProfitAnalysisView
  hidden: boolean
}) {
  const { quadrant } = analysis
  const [hovered, setHovered] = useState<{
    point: CustomerQuadrantPointView
    cx: number
    cy: number
  } | null>(null)
  const width = 680
  const height = 380
  const padding = { top: 26, right: 40, bottom: 52, left: 64 }
  const plotWidth = width - padding.left - padding.right
  const plotHeight = height - padding.top - padding.bottom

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
  // 客户实收差距悬殊时，单段对数轴会把高实收客户压在半边窄带里。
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

  const labels = [...quadrant.points].sort((left, right) => right.received - left.received).slice(0, 5)
  const maxReceived = quadrant.points[0]?.received ?? 1
  const pointColor = (point: { xValue: number; marginValue: number }) => {
    const highAmount = point.xValue >= quadrant.amountSplit
    const highMargin = point.marginValue >= quadrant.marginSplit
    if (highAmount && highMargin) return '#059669'
    if (highAmount) return '#2563eb'
    if (highMargin) return '#d97706'
    return '#94a3b8'
  }
  const marks = quadrant.points.map((point) => {
    const radius = 4 + Math.min(4, Math.sqrt(point.received / maxReceived) * 4)
    const plottedMargin = Math.min(rawMaxY, Math.max(rawMinY, point.marginValue))
    return {
      point,
      radius,
      cx: plotX(point.xValue),
      cy: plotY(plottedMargin),
      color: pointColor(point),
      href: point.customerId ? `/customers/${point.customerId}` : null,
    }
  })

  const summary = [
    { key: 'core', label: '核心客户', note: '高实收 · 高利润', className: 'text-emerald-700 bg-emerald-50' },
    { key: 'scale', label: '规模客户', note: '高实收 · 低利润', className: 'text-blue-700 bg-blue-50' },
    { key: 'potential', label: '潜力客户', note: '低实收 · 高利润', className: 'text-amber-700 bg-amber-50' },
    { key: 'longTail', label: '长尾客户', note: '低实收 · 低利润', className: 'text-slate-600 bg-slate-100' },
  ] as const

  return (
    <section className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3">
        <div>
          <h2 className="text-base font-medium">客户利润四象限</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            横轴为客户实收（对数），纵轴为订单利润率；以实收中位数和整体加权利润率分界
          </p>
        </div>
        <span className="text-sm text-muted-foreground">
          有效样本 {maskCountText(hidden, quadrant.points.length)}
        </span>
      </div>
      <div className="p-5">
        {quadrant.points.length < 4 ? (
          <div className="py-12 text-center text-base text-muted-foreground">
            有效客户不足 4 位，暂不绘制四象限
          </div>
        ) : hidden ? (
          <div className="h-[300px]">
            <HiddenBlock />
          </div>
        ) : (
          <div className="relative">
            <svg
              viewBox={`0 0 ${width} ${height}`}
              className="h-auto w-full"
              role="img"
              aria-label="客户利润四象限散点图"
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
                  fontSize="16"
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
                  fontSize="16"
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
              fontSize="16"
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
            <text x={padding.left + 6} y={padding.top + 14} fontSize="16" fill="#b45309">
              低实收 · 高利润
            </text>
            <text
              x={padding.left + plotWidth - 6}
              y={padding.top + 14}
              textAnchor="end"
              fontSize="16"
              fill="#047857"
            >
              高实收 · 高利润
            </text>
            <text
              x={padding.left + plotWidth - 6}
              y={padding.top + plotHeight - 8}
              textAnchor="end"
              fontSize="16"
              fill="#1d4ed8"
            >
              高实收 · 低利润
            </text>
            <text
              x={padding.left + 6}
              y={padding.top + plotHeight - 8}
              fontSize="16"
              fill="#64748b"
            >
              低实收 · 低利润
            </text>

            {marks.map((mark) => {
              const active = hovered?.point.key === mark.point.key
              const showTooltip = () =>
                setHovered({ point: mark.point, cx: mark.cx, cy: mark.cy })
              const hideTooltip = () =>
                setHovered((current) =>
                  current?.point.key === mark.point.key ? null : current,
                )
              const dot = (
                <>
                  <circle cx={mark.cx} cy={mark.cy} r={mark.radius + 5} fill="transparent" />
                  <circle
                    cx={mark.cx}
                    cy={mark.cy}
                    r={active ? mark.radius + 1 : mark.radius}
                    fill={mark.color}
                    fillOpacity={active ? 0.95 : 0.7}
                    stroke="#ffffff"
                    strokeWidth="1.2"
                  />
                </>
              )
              return mark.href ? (
                <a
                  key={mark.point.key}
                  href={mark.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="cursor-pointer"
                  aria-label={`${mark.point.name}：实收 ${money(mark.point.received)}，利润 ${money(mark.point.profit)}，利润率 ${percent(mark.point.marginValue)}，点击在新页面打开客户详情`}
                  onMouseEnter={showTooltip}
                  onMouseLeave={hideTooltip}
                  onFocus={showTooltip}
                  onBlur={hideTooltip}
                >
                  {dot}
                </a>
              ) : (
                <g
                  key={mark.point.key}
                  onMouseEnter={showTooltip}
                  onMouseLeave={hideTooltip}
                >
                  {dot}
                </g>
              )
            })}
            <text
              x={padding.left + plotWidth / 2}
              y={height - 10}
              textAnchor="middle"
              fontSize="16"
              fill="#94a3b8"
            >
              客户实收（元，对数刻度）
            </text>
          </svg>
            {hovered && (
              <div
                className="pointer-events-none absolute z-10 w-max max-w-56 rounded-lg border bg-popover/95 px-3 py-2 text-xs shadow-lg backdrop-blur"
                style={{
                  left: `${(hovered.cx / width) * 100}%`,
                  top: `${(hovered.cy / height) * 100}%`,
                  transform: `translate(${
                    hovered.cx / width < 0.24
                      ? '0'
                      : hovered.cx / width > 0.76
                        ? '-100%'
                        : '-50%'
                  }, ${hovered.cy / height < 0.28 ? '14px' : 'calc(-100% - 14px)'})`,
                }}
              >
                <div className="break-words text-sm font-semibold text-foreground">
                  {hovered.point.name}
                </div>
                <div className="mt-1 space-y-0.5 tabular-nums text-muted-foreground">
                  <div>实收 {money(hovered.point.received)}</div>
                  <div>利润 {money(hovered.point.profit)}</div>
                  <div>利润率 {percent(hovered.point.marginValue)}</div>
                </div>
                <div className="mt-1 text-[11px] text-primary">
                  {hovered.point.customerId
                    ? '点击在新页面打开客户详情'
                    : '未绑定客户，无法打开客户详情'}
                </div>
              </div>
            )}
          </div>
        )}
        {sortedMargins.length >= 8 && (
          <p className="mt-1 text-[13px] text-muted-foreground">
            横轴以客户实收中位数为界分成左右等宽两段、各自按对数刻度展开；纵轴按 P5–P95 展示，超出范围的客户贴边绘制；悬停散点可查看客户名称与真实利润率，点击散点在新页面打开该客户详情。
          </p>
        )}
        {labels.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[13px] text-muted-foreground">
            <span className="font-medium text-foreground">TOP5</span>
            {labels.map((point) => (
              <span
                key={`chip-${point.key}`}
                className="inline-flex max-w-full items-center gap-1 rounded-full bg-muted/60 px-2 py-0.5"
              >
                <i
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: pointColor(point) }}
                />
                <span className="max-w-[140px] truncate text-foreground">{point.name}</span>
                <span className="tabular-nums">{maskPercentText(hidden, percent(point.marginValue))}</span>
              </span>
            ))}
          </div>
        )}
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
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
            另有 {maskCountText(hidden, quadrant.excludedCount)} 位客户因实收为 0 未纳入散点图。
          </p>
        )}
      </div>
    </section>
  )
}

function CountryQuadrantPanel({
  analysis,
  hidden,
}: {
  analysis: CustomerCountryAnalysisView
  hidden: boolean
}) {
  const { quadrant } = analysis
  const width = 720
  const height = 380
  const padding = { top: 26, right: 40, bottom: 52, left: 64 }
  const plotWidth = width - padding.left - padding.right
  const plotHeight = height - padding.top - padding.bottom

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
  // 国家实收两极分化时，单段对数轴会把高实收国家压在半边窄带里。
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

  const topCountries = [...quadrant.points]
    .sort((left, right) => right.received - left.received)
    .slice(0, 5)
  const maxReceived = quadrant.points[0]?.received ?? 1
  const pointColor = (point: { xValue: number; marginValue: number }) => {
    const highAmount = point.xValue >= quadrant.amountSplit
    const highMargin = point.marginValue >= quadrant.marginSplit
    if (highAmount && highMargin) return '#059669'
    if (highAmount) return '#2563eb'
    if (highMargin) return '#d97706'
    return '#94a3b8'
  }

  const summary = [
    { key: 'core', label: '核心国家', note: '高实收 · 高利润', className: 'text-emerald-700 bg-emerald-50' },
    { key: 'scale', label: '规模国家', note: '高实收 · 低利润', className: 'text-blue-700 bg-blue-50' },
    { key: 'potential', label: '潜力国家', note: '低实收 · 高利润', className: 'text-amber-700 bg-amber-50' },
    { key: 'longTail', label: '长尾国家', note: '低实收 · 低利润', className: 'text-slate-600 bg-slate-100' },
  ] as const

  // 圆点直接标注国家名：按实收从大到小贪心排布，候选位置依次尝试，尽量不压点、不互相重叠。
  const labelFontSize = 11
  const estimateTextWidth = (text: string) => {
    let sum = 0
    for (const ch of text) {
      sum += ch.charCodeAt(0) > 255 ? labelFontSize : labelFontSize * 0.58
    }
    return sum
  }
  const marks = quadrant.points.map((point) => {
    const radius = 4 + Math.min(4, Math.sqrt(point.received / maxReceived) * 4)
    const plottedMargin = Math.min(rawMaxY, Math.max(rawMinY, point.marginValue))
    return {
      point,
      radius,
      cx: plotX(point.xValue),
      cy: plotY(plottedMargin),
      color: pointColor(point),
    }
  })
  const labelBoxes: { x1: number; y1: number; x2: number; y2: number }[] = []
  const labelLayouts: {
    key: string
    text: string
    x: number
    y: number
    anchor: 'start' | 'end' | 'middle'
  }[] = []
  const orderedMarks = [...marks].sort(
    (left, right) => right.point.received - left.point.received,
  )
  for (const mark of orderedMarks) {
    const text = mark.point.name
    const textWidth = estimateTextWidth(text)
    const textHeight = labelFontSize + 2
    const candidates: { dx: number; dy: number; anchor: 'start' | 'end' | 'middle' }[] = [
      { dx: mark.radius + 4, dy: 4, anchor: 'start' },
      { dx: -(mark.radius + 4), dy: 4, anchor: 'end' },
      { dx: 0, dy: -(mark.radius + 5), anchor: 'middle' },
      { dx: 0, dy: mark.radius + 14, anchor: 'middle' },
      { dx: mark.radius + 4, dy: -8, anchor: 'start' },
      { dx: -(mark.radius + 4), dy: -8, anchor: 'end' },
      { dx: 0, dy: -(mark.radius + 16), anchor: 'middle' },
      { dx: 0, dy: mark.radius + 26, anchor: 'middle' },
    ]
    const boxFor = (candidate: { dx: number; dy: number; anchor: 'start' | 'end' | 'middle' }) => {
      const x = mark.cx + candidate.dx
      const y = mark.cy + candidate.dy
      const x1 =
        candidate.anchor === 'start'
          ? x
          : candidate.anchor === 'end'
            ? x - textWidth
            : x - textWidth / 2
      return {
        x,
        y,
        anchor: candidate.anchor,
        box: { x1, x2: x1 + textWidth, y1: y - textHeight + 2, y2: y + 2 },
      }
    }
    const fits = (box: { x1: number; y1: number; x2: number; y2: number }) =>
      box.x1 >= padding.left - 2 &&
      box.x2 <= padding.left + plotWidth + 2 &&
      box.y1 >= padding.top - 2 &&
      box.y2 <= padding.top + plotHeight + 2 &&
      labelBoxes.every(
        (other) =>
          box.x2 <= other.x1 - 1 ||
          box.x1 >= other.x2 + 1 ||
          box.y2 <= other.y1 - 1 ||
          box.y1 >= other.y2 + 1,
      ) &&
      marks.every((other) => {
        if (other.point.key === mark.point.key) return true
        return (
          box.x2 <= other.cx - other.radius - 1 ||
          box.x1 >= other.cx + other.radius + 1 ||
          box.y2 <= other.cy - other.radius - 1 ||
          box.y1 >= other.cy + other.radius + 1
        )
      })
    let placed = false
    for (const candidate of candidates) {
      const { x, y, box } = boxFor(candidate)
      if (fits(box)) {
        labelBoxes.push(box)
        labelLayouts.push({ key: mark.point.key, text, x, y, anchor: candidate.anchor })
        placed = true
        break
      }
    }
    if (!placed) {
      // 实在放不下也保留（确保每个国家都有标注）；优先选仍在绘图区内、只是与相邻文字贴身的位置，
      // 白色描边保证与圆点、相邻文字可分辨。
      const inBounds = (box: { x1: number; y1: number; x2: number; y2: number }) =>
        box.x1 >= padding.left - 2 &&
        box.x2 <= padding.left + plotWidth + 2 &&
        box.y1 >= padding.top - 2 &&
        box.y2 <= padding.top + plotHeight + 2
      let fallback = boxFor(candidates[0])
      if (!inBounds(fallback.box)) {
        const alternative = candidates
          .map((candidate) => boxFor(candidate))
          .find((item) => inBounds(item.box))
        if (alternative) fallback = alternative
      }
      labelBoxes.push(fallback.box)
      labelLayouts.push({
        key: mark.point.key,
        text,
        x: fallback.x,
        y: fallback.y,
        anchor: fallback.anchor,
      })
    }
  }

  return (
    <section className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3">
        <div>
          <h2 className="text-base font-medium">国家/地区利润四象限</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            横轴为国家实收（对数），纵轴为国家订单利润率；以国家实收中位数和参与绘图国家的加权利润率分界
          </p>
        </div>
        <span className="text-sm text-muted-foreground">
          有效样本 {maskCountText(hidden, quadrant.points.length)}
        </span>
      </div>
      <div className="p-5">
        {quadrant.points.length < 4 ? (
          <div className="py-12 text-center text-base text-muted-foreground">
            有效国家不足 4 个，暂不绘制四象限
          </div>
        ) : hidden ? (
          <div className="h-[300px]">
            <HiddenBlock />
          </div>
        ) : (
          <div className="mx-auto w-full max-w-[1150px]">
            <svg
              viewBox={`0 0 ${width} ${height}`}
              className="h-auto w-full"
              role="img"
              aria-label="国家利润四象限散点图"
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

            {marks.map((mark) => (
              <circle
                key={mark.point.key}
                cx={mark.cx}
                cy={mark.cy}
                r={mark.radius}
                fill={mark.color}
                fillOpacity="0.7"
                stroke="#ffffff"
                strokeWidth="1.2"
              >
                <title>
                  {`${mark.point.name}：实收 ${money(mark.point.received)}，利润 ${money(mark.point.profit)}，利润率 ${percent(mark.point.marginValue)}`}
                </title>
              </circle>
            ))}
            {labelLayouts.map((label) => (
              <text
                key={`label-${label.key}`}
                x={label.x}
                y={label.y}
                textAnchor={label.anchor}
                fontSize={labelFontSize}
                fill="#334155"
                stroke="#ffffff"
                strokeWidth="3"
                strokeLinejoin="round"
                paintOrder="stroke"
              >
                {label.text}
              </text>
            ))}
            <text
              x={padding.left + plotWidth / 2}
              y={height - 10}
              textAnchor="middle"
              fontSize="12"
              fill="#94a3b8"
            >
              国家实收（元，对数刻度）
            </text>
            </svg>
          </div>
        )}
        {sortedMargins.length >= 8 && (
          <p className="mt-1 text-[13px] text-muted-foreground">
            横轴以国家实收中位数为界分成左右等宽两段、各自按对数刻度展开；纵轴按 P5–P95 展示，超出范围的国家贴边绘制；悬停散点可查看真实利润率。
          </p>
        )}
        {topCountries.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[13px] text-muted-foreground">
            <span className="font-medium text-foreground">TOP5 国家</span>
            {topCountries.map((point) => (
              <span
                key={`chip-${point.key}`}
                className="inline-flex max-w-full items-center gap-1 rounded-full bg-muted/60 px-2 py-0.5"
              >
                <i
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: pointColor(point) }}
                />
                <span className="max-w-[140px] truncate text-foreground">{point.name}</span>
                <span className="tabular-nums">{maskPercentText(hidden, percent(point.marginValue))}</span>
              </span>
            ))}
          </div>
        )}
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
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
        <p className="mt-2 text-sm text-muted-foreground">
          未填写国家不参与绘图
          {quadrant.excludedCount > 0
            ? `；另有 ${maskCountText(hidden, quadrant.excludedCount)} 个国家/地区因实收为 0 或利润率不可计算未纳入。`
            : '。'}
        </p>
      </div>
    </section>
  )
}

function OrderTierPanel({
  analysis,
  hidden,
}: {
  analysis: CustomerProfitAnalysisView
  hidden: boolean
}) {
  return (
    <section className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3">
        <div>
          <h2 className="text-base font-medium">单据金额分层</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            按订单实收分档 · 订单数 {maskCountText(hidden, analysis.totals.orderCount)}
          </p>
        </div>
        <span className="text-sm text-muted-foreground">P25 / P50 / P75 / P90 动态分档</span>
      </div>
      <div className="overflow-x-auto p-5">
        <table className="w-full min-w-[600px] text-base">
          <thead>
            <tr className="border-b text-sm text-muted-foreground">
              <th className="pb-2 text-left font-medium">金额分层</th>
              <th className="pb-2 text-right font-medium">订单数</th>
              <th className="pb-2 text-right font-medium">实收</th>
              <th className="pb-2 text-right font-medium">利润</th>
              <th className="pb-2 text-right font-medium">利润率</th>
              <th className="w-28 pb-2 pl-4 text-left font-medium">实收占比</th>
            </tr>
          </thead>
          <tbody>
            {analysis.orderTiers.map((tier, index) => (
              <tr key={tier.key} className="border-b last:border-0">
                <td className="py-2.5 pr-2 text-sm">
                  {hidden ? `分层 ${index + 1}` : tier.label}
                </td>
                <td className="py-2.5 text-right text-sm tabular-nums">
                  {maskCountText(hidden, tier.orderCount)}
                </td>
                <td className="py-2.5 text-right text-sm tabular-nums">
                  {maskMoneyText(hidden, money(tier.received))}
                </td>
                <td className="py-2.5 text-right text-sm tabular-nums">
                  {maskMoneyText(hidden, money(tier.profit))}
                </td>
                <td className={`py-2.5 text-right text-sm tabular-nums ${marginClass(tier.margin)}`}>
                  {maskPercentText(hidden, percent(tier.margin))}
                </td>
                <td className="py-2.5 pl-4">
                  <div className="flex items-center gap-2">
                    <div
                      className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100"
                      style={hidden ? HIDDEN_BAR_STYLE : undefined}
                    >
                      {!hidden && (
                        <div
                          className="h-full rounded-full bg-blue-500"
                          style={{
                            width: `${Math.max(0, Math.min(100, tier.receivedShare))}%`,
                          }}
                        />
                      )}
                    </div>
                    <span className="w-12 text-right text-[13px] tabular-nums text-muted-foreground">
                      {maskPercentText(hidden, percent(tier.receivedShare))}
                    </span>
                  </div>
                </td>
              </tr>
            ))}
            {analysis.orderTiers.length === 0 && (
              <tr>
                <td colSpan={6} className="py-8 text-center text-base text-muted-foreground">
                  暂无订单
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}

export function CustomerProfitPreview({
  analyses,
  countryAnalyses,
  initialYear,
  initialMonthCodes,
  currentYear,
}: {
  /** 服务端预先聚合好的分析视图，切换业务线不再重算或回传原始行。 */
  analyses: Record<BusinessLineViewKey, CustomerProfitAnalysisView>
  countryAnalyses: Record<BusinessLineViewKey, CustomerCountryAnalysisView>
  initialYear: string
  initialMonthCodes: string[]
  currentYear: string
}) {
  const [dataVisible, setDataVisible] = useState(false)
  const hidden = !dataVisible
  const [lineFilter, setLineFilter] = useState<BusinessLineViewKey>('all')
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
  const analysis = analyses[lineFilter]
  const countryAnalysis = countryAnalyses[lineFilter]
  const businessLines = analyses.all.businessLines
  const allOrderCount = analyses.all.totals.orderCount
  const lineLabel =
    lineFilter === 'all' ? '全部业务线' : lineFilter === 'cn' ? '1688' : '国际站'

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
              利润分析 · 客户维度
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
            <h1 className="text-3xl font-semibold tracking-tight">客户利润分析</h1>
            <p className="mt-1 max-w-3xl text-base leading-6 text-muted-foreground">
              沿用利润核算口径，按客户汇总已双结清商品行的实收与订单利润，并按订单币种区分
              1688（人民币订单）与国际站（美元订单）。不改变订单利润计算，金额统一折算为人民币，
              客户名称优先取下单时快照。
            </p>
          </div>
        </div>
      </section>

      <ProfitRangeFilter
        year={initialYear}
        monthCodes={initialMonthCodes}
        yearOptions={profitYearOptions(currentYear, initialYear)}
        basePath="/finance/profit/customers"
      />

      <section className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-xl border bg-card px-4 py-3">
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
                onClick={() => setLineFilter(value)}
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
          label="客户订单利润"
          value={maskMoneyText(hidden, money(analysis.totals.profit))}
          accent
          note={
            <>
              整体加权利润率 {maskPercentText(hidden, percent(analysis.totals.margin))} ·{' '}
              {range.label} · {lineLabel}
            </>
          }
        />
        <Metric
          label="实收总额"
          value={maskMoneyText(hidden, money(analysis.totals.received))}
          note={`${maskCountText(hidden, analysis.totals.lineCount)} 条已双结清商品行`}
        />
        <Metric
          label="成交客户 / 订单"
          value={`${maskCountText(hidden, analysis.totals.customerCount)} / ${maskCountText(hidden, analysis.totals.orderCount)}`}
          note="客户数按订单客户归集；订单数按订单去重"
        />
        <Metric
          label="TOP1 客户利润占比"
          value={
            analysis.topCustomerSay
              ? maskPercentText(hidden, percent(analysis.topCustomerSay.profitShare))
              : '—'
          }
          note={
            analysis.topCustomerSay
              ? `按实收排序 · ${analysis.topCustomerSay.name} · 实收占比 ${maskPercentText(hidden, percent(analysis.topCustomerSay.receivedShare))}`
              : '所选范围暂无客户'
          }
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.35fr_1fr]">
        <Top10Panel analysis={analysis} hidden={hidden} />
        <ConcentrationPanel analysis={analysis} hidden={hidden} />
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.45fr_1fr]">
        <CountryDetailPanel analysis={countryAnalysis} hidden={hidden} />
        <CountryInsightPanel analysis={countryAnalysis} hidden={hidden} />
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.25fr_1fr]">
        <QuadrantPanel analysis={analysis} hidden={hidden} />
        <OrderTierPanel analysis={analysis} hidden={hidden} />
      </div>

      <CountryQuadrantPanel analysis={countryAnalysis} hidden={hidden} />

      <section className="rounded-xl border border-dashed bg-muted/20 px-5 py-4 text-sm leading-6 text-muted-foreground">
        <p>
          <b className="font-medium text-foreground">口径说明：</b>
          仅统计订单未作废、商品行已完成成本结清和提成结清（确认状态）的记录；美元订单还需已填写结清汇率，金额统一折算为人民币。
          业务线按订单原始币种区分：人民币订单归入 1688，美元订单归入 国际站，切换业务线后各区块按该业务线重新聚合。
          订单实收、运费、手续费与运费提成按商品行实收权重分摊，因此同一订单可能拆成多行。
          客户名称优先取订单上的客户名称快照，缺失时用客户档案当前名称兜底；未绑定客户的订单归入「未绑定客户」。
        </p>
        <p className="mt-1">
          客户集中度按实收降序累计；四象限以客户实收中位数和整体加权利润率为分界；单据金额分层按订单实收的 P25 / P50 / P75 / P90 动态分档。
          国家/地区取客户档案当前国家（未绑定客户或未填写国家归入「未填写国家」），按订单可见范围统计；
          国家利润率比较只在实收占比 ≥ 5% 的国家之间进行，避免小样本失真；TOP1 实收占比 ≥ 50% 记为高度集中、30%–50% 记为中度集中。全部、1688、国际站各业务线下均提供国家/地区四象限：
          以国家实收中位数和参与绘图国家的加权利润率分界，未填写国家不参与绘图。本页为只读聚合，不写回任何数据。
        </p>
      </section>
    </div>
  )
}
