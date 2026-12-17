'use client'

import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import type {
  BusinessPerformanceMonthlyOverviewRow,
  BusinessPerformanceShopGroup,
} from '@/types'

type CurrencyCode = 'CNY' | 'USD'

interface MonthBucket {
  month: number
  orderAmount: number
  receivedAmount: number
  orderCount: number
}

interface GroupSeries {
  key: string
  name: string
  currency: CurrencyCode
  months: MonthBucket[]
  totalOrder: number
  totalReceived: number
  totalCount: number
}

const MONEY_FORMAT: Record<CurrencyCode, Intl.NumberFormat> = {
  CNY: new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  USD: new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
}

function normalizeCurrency(currency?: string | null): CurrencyCode {
  return currency?.toUpperCase() === 'USD' ? 'USD' : 'CNY'
}

function currencyLabel(currency: CurrencyCode) {
  return currency === 'USD' ? '美元' : '人民币'
}

function formatMoney(amount: number, currency: CurrencyCode) {
  const safe = Number.isFinite(amount) ? amount : 0
  return `${currency === 'USD' ? '$' : '¥'}${MONEY_FORMAT[currency].format(safe)}`
}

function formatCompact(amount: number, currency: CurrencyCode) {
  if (!Number.isFinite(amount) || amount <= 0) return '—'
  return currency === 'USD' ? (amount / 10000).toFixed(2) : (amount / 10000).toFixed(1)
}

function formatPercent(received: number, total: number) {
  if (!Number.isFinite(received) || !Number.isFinite(total) || total <= 0) return '—'
  return `${((received / total) * 100).toFixed(1)}%`
}

function currentShanghaiMonthKey() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(new Date())
  const year = parts.find((part) => part.type === 'year')?.value ?? ''
  const month = parts.find((part) => part.type === 'month')?.value ?? ''
  return `${year}-${month}`
}

function buildGroupSeries(
  shopGroups: BusinessPerformanceShopGroup[],
  selectedShopGroupId: string | undefined,
  rows: BusinessPerformanceMonthlyOverviewRow[],
): GroupSeries[] {
  const rowsByGroup = new Map<string, BusinessPerformanceMonthlyOverviewRow[]>()
  for (const row of rows) {
    const key = row.shop_group_id ?? '__ungrouped__'
    const list = rowsByGroup.get(key)
    if (list) list.push(row)
    else rowsByGroup.set(key, [row])
  }

  const definitions: Array<{ key: string; name: string; currency?: string }> = []
  if (selectedShopGroupId) {
    const selected = shopGroups.find((group) => group.shop_group_id === selectedShopGroupId)
    if (selected) {
      definitions.push({
        key: selected.shop_group_id,
        name: selected.shop_group_name,
        currency: selected.currency,
      })
    } else {
      const firstRow = rowsByGroup.get(selectedShopGroupId)?.[0]
      definitions.push({
        key: selectedShopGroupId,
        name: firstRow?.shop_group_name || '当前店铺分组',
        currency: firstRow?.currency,
      })
    }
  } else {
    const optionKeys = new Set<string>()
    for (const group of shopGroups) {
      optionKeys.add(group.shop_group_id)
      definitions.push({
        key: group.shop_group_id,
        name: group.shop_group_name,
        currency: group.currency,
      })
    }
    for (const [key, groupRows] of rowsByGroup.entries()) {
      if (optionKeys.has(key)) continue
      definitions.push({
        key,
        name: groupRows[0]?.shop_group_name || '未分组',
        currency: groupRows[0]?.currency,
      })
    }
  }

  return definitions.map((definition) => {
    const groupRows = rowsByGroup.get(definition.key) ?? []
    const optionCurrency = normalizeCurrency(definition.currency)
    const matchingRows = groupRows.filter((row) => normalizeCurrency(row.currency) === optionCurrency)
    const currency = groupRows.length > 0 && matchingRows.length === 0
      ? normalizeCurrency(groupRows[0]?.currency)
      : optionCurrency
    const months: MonthBucket[] = Array.from({ length: 12 }, (_, index) => ({
      month: index + 1,
      orderAmount: 0,
      receivedAmount: 0,
      orderCount: 0,
    }))
    for (const row of matchingRows.length > 0 ? matchingRows : groupRows) {
      if (normalizeCurrency(row.currency) !== currency) continue
      const month = Number(row.month_key?.slice(5, 7))
      if (!Number.isInteger(month) || month < 1 || month > 12) continue
      const bucket = months[month - 1]
      bucket.orderAmount += Number(row.order_total_amount ?? 0)
      bucket.receivedAmount += Number(row.received_amount ?? 0)
      bucket.orderCount += Number(row.order_count ?? 0)
    }
    return {
      key: definition.key,
      name: definition.name,
      currency,
      months,
      totalOrder: months.reduce((sum, item) => sum + item.orderAmount, 0),
      totalReceived: months.reduce((sum, item) => sum + item.receivedAmount, 0),
      totalCount: months.reduce((sum, item) => sum + item.orderCount, 0),
    }
  })
}

function MetricPanel({
  kind,
  group,
  yearKey,
  currentMonthKey,
  isSingle,
}: {
  kind: 'order' | 'received'
  group: GroupSeries
  yearKey: string
  currentMonthKey: string
  isSingle: boolean
}) {
  const isOrder = kind === 'order'
  const isUsd = group.currency === 'USD'
  const amounts = group.months.map((item) => (isOrder ? item.orderAmount : item.receivedAmount))
  const total = amounts.reduce((sum, item) => sum + item, 0)
  const maxValue = Math.max(0, ...amounts)
  const title = isOrder ? '每月订单总金额' : '每月收款金额'
  const unit = isUsd ? '万美元' : '万元'
  const subTotal = isOrder
    ? `全年 ${group.totalCount} 笔订单`
    : `收现率 ${formatPercent(total, group.totalOrder)}（占订单总额）`

  return (
    <div
      className={cn(
        'min-w-0 rounded-xl border px-3 pb-2.5 pt-3',
        isUsd
          ? 'border-blue-200 bg-blue-50/50'
          : 'border-orange-200 bg-orange-50/50',
        !isOrder && 'bg-card',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className={cn('text-xs font-bold leading-tight', isUsd ? 'text-blue-700' : 'text-orange-700')}>
            {title}
          </div>
          <div className="mt-1 text-[10.5px] text-muted-foreground">
            {isOrder ? '按下单日期归属月份' : '按收款日期归属月份'}
          </div>
        </div>
        <div className="min-w-0 text-right">
          {isOrder ? (
            <>
              <strong className="block whitespace-nowrap text-[17px] font-bold tracking-tight tabular-nums">
                {formatMoney(total, group.currency)}
              </strong>
              <small className="mt-0.5 block text-[10.5px] text-muted-foreground">{subTotal}</small>
            </>
          ) : (
            <div className="flex flex-wrap items-baseline justify-end gap-x-1.5 gap-y-0.5">
              <strong className="whitespace-nowrap text-[17px] font-bold tracking-tight tabular-nums">
                {formatMoney(total, group.currency)}
              </strong>
              <small className="whitespace-nowrap text-[10.5px] text-muted-foreground">{subTotal}</small>
            </div>
          )}
        </div>
      </div>
      <div className="mb-0.5 flex justify-end text-[10px] text-muted-foreground">单位：{unit}</div>
      <div className="grid grid-cols-12 items-end gap-1">
        {amounts.map((amount, index) => {
          const month = index + 1
          const isCurrent = `${yearKey}-${String(month).padStart(2, '0')}` === currentMonthKey
          const height = maxValue > 0 && amount > 0
            ? Math.min(100, Math.max(2, (amount / maxValue) * 100))
            : 0
          const tooltip = isOrder
            ? `${month}月 · ${group.name} 订单总额 ${formatMoney(amount, group.currency)} · ${group.months[index].orderCount} 笔订单`
            : `${month}月 · ${group.name} 收款金额 ${formatMoney(amount, group.currency)}`
          const tooltipPosition = index < 2
            ? 'left-0'
            : index > 9
              ? 'right-0'
              : 'left-1/2 -translate-x-1/2'
          return (
            <div
              key={month}
              className="group relative flex min-w-0 flex-col items-center pb-0.5"
              title={tooltip}
            >
              <span
                className={cn(
                  'h-5 whitespace-nowrap text-xs font-bold leading-5 tabular-nums',
                  amount <= 0
                    ? 'font-normal text-slate-400'
                    : isUsd
                      ? 'text-blue-800'
                      : 'text-orange-800',
                )}
              >
                {formatCompact(amount, group.currency)}
              </span>
              <div
                className={cn(
                  'flex w-full items-end justify-center border-b border-slate-200',
                  isSingle ? 'h-[122px]' : 'h-[104px]',
                )}
                style={{
                  backgroundImage:
                    'linear-gradient(to top, rgba(148,163,184,0.10) 1px, transparent 1px)',
                  backgroundSize: '100% 33.333%',
                }}
              >
                {height > 0 && (
                  <span
                    className={cn(
                      'block w-[62%] min-w-[8px] max-w-[26px] rounded-t-[5px] rounded-b-[2px] transition-[filter] group-hover:brightness-95',
                      isUsd
                        ? isOrder
                          ? 'bg-gradient-to-t from-blue-700 to-blue-400'
                          : 'bg-gradient-to-t from-blue-600 to-blue-300 opacity-80'
                        : isOrder
                          ? 'bg-gradient-to-t from-orange-600 to-orange-400'
                          : 'bg-gradient-to-t from-orange-500 to-orange-300 opacity-80',
                      isCurrent && 'ring-2 ring-white/80',
                    )}
                    style={{ height: `${height}%` }}
                  />
                )}
              </div>
              <span
                className={cn(
                  'mt-1 whitespace-nowrap text-[10px] leading-none text-muted-foreground',
                  isCurrent && 'font-bold text-foreground',
                )}
              >
                {month}月
              </span>
              <span
                className={cn(
                  'pointer-events-none absolute bottom-[calc(100%+6px)] z-30 hidden whitespace-nowrap rounded-md bg-slate-900 px-2 py-1 text-[10.5px] leading-snug text-white shadow-lg group-hover:block',
                  tooltipPosition,
                )}
              >
                {tooltip}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function ShopGroupYearCharts({
  shopGroups,
  selectedShopGroupId,
  rows,
  yearKey,
  title = '今年每月业绩',
  scopeLabel: scopeLabelOverride,
  description: descriptionOverride,
  footerNote: footerNoteOverride,
  action,
}: {
  shopGroups: BusinessPerformanceShopGroup[]
  selectedShopGroupId?: string
  rows: BusinessPerformanceMonthlyOverviewRow[]
  yearKey: string
  title?: string
  scopeLabel?: string
  description?: string
  footerNote?: string
  action?: ReactNode
}) {
  const groups = buildGroupSeries(shopGroups, selectedShopGroupId, rows)
  const isSingle = Boolean(selectedShopGroupId)
  const selectedGroup = isSingle
    ? groups[0] ?? null
    : null
  const currentMonthKey = currentShanghaiMonthKey()
  const groupNames = shopGroups.map((group) => group.shop_group_name).join(' 与 ')
  const computedScopeLabel = selectedGroup
    ? `${selectedGroup.name} · ${currencyLabel(selectedGroup.currency)}`
    : '全部部门'
  const scopeLabel = scopeLabelOverride ?? computedScopeLabel
  const description = descriptionOverride ?? (
    isSingle
      ? `已按店铺分组过滤，展示${scopeLabel}两张柱形图：每月订单总金额（按下单日期归月）与每月收款金额（按收款日期归月）；作废订单不计入`
      : `${groupNames || '各店铺分组'}各展示两张柱形图：每月订单总金额（按下单日期归月）与每月收款金额（按收款日期归月）；作废订单不计入，人民币与美元分开展示、各自独立刻度`
  )
  const footerNote = footerNoteOverride ?? (
    isSingle
      ? '统计口径：订单总金额按下单日期归属月份、收款金额按收款日期归属月份，作废订单不计入；已按店铺分组过滤，仅展示本部门两张柱形图。'
      : '统计口径：订单总金额按下单日期归属月份、收款金额按收款日期归属月份；作废订单不计入；各部门币种独立刻度，每个面板按自身全年最大月缩放。'
  )

  return (
    <section
      className="rounded-xl border bg-card p-4 shadow-[0_2px_8px_rgb(15_23_42/0.04)] sm:px-[18px] sm:pt-4"
      aria-label={title}
    >
      <div className="mb-3 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold">{title}</h2>
            <span className="inline-flex h-[21px] items-center rounded-full bg-slate-100 px-2 text-[10.5px] font-semibold text-muted-foreground">
              {yearKey} 年
            </span>
            <span
              className={cn(
                'inline-flex h-[21px] items-center rounded-full px-2 text-[10.5px] font-semibold',
                selectedGroup
                  ? selectedGroup.currency === 'USD'
                    ? 'bg-blue-100 text-blue-700'
                    : 'bg-orange-100 text-orange-700'
                  : 'bg-blue-50 text-blue-700',
              )}
            >
              {scopeLabel}
            </span>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{description}</p>
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      <div className="flex flex-col gap-4">
        {groups.map((group) => {
          const isUsd = group.currency === 'USD'
          return (
            <div key={group.key} className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 text-[12.5px] font-bold leading-none',
                    isUsd ? 'text-blue-700' : 'text-orange-700',
                  )}
                >
                  <i
                    className={cn(
                      'inline-block h-[7px] w-[7px] rounded-full',
                      isUsd ? 'bg-blue-600' : 'bg-orange-600',
                    )}
                  />
                  {group.name} · {currencyLabel(group.currency)}
                </span>
                <span className="text-[11px] tabular-nums text-muted-foreground">
                  全年订单 {formatMoney(group.totalOrder, group.currency)} · 全年已收{' '}
                  {formatMoney(group.totalReceived, group.currency)}
                </span>
              </div>
              <div className="grid gap-3.5 md:grid-cols-2">
                <MetricPanel
                  kind="order"
                  group={group}
                  yearKey={yearKey}
                  currentMonthKey={currentMonthKey}
                  isSingle={isSingle}
                />
                <MetricPanel
                  kind="received"
                  group={group}
                  yearKey={yearKey}
                  currentMonthKey={currentMonthKey}
                  isSingle={isSingle}
                />
              </div>
            </div>
          )
        })}
        {groups.length === 0 && (
          <div className="rounded-lg border border-dashed py-10 text-center text-xs text-muted-foreground">
            暂无店铺分组业绩数据
          </div>
        )}
      </div>
      <div className="mt-3 flex flex-wrap justify-between gap-2 border-t border-dashed pt-2.5 text-[11px] leading-relaxed text-muted-foreground">
        <span>{footerNote}</span>
        <span>悬浮月份可查看精确金额；当前月高亮显示</span>
      </div>
    </section>
  )
}
