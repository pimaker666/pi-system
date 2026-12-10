'use client'

import { Fragment, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Download } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { MultiSelectFilter } from '@/components/shared/multi-select-filter'
import {
  SETTLED_MULTI_DIMENSIONS,
  settledDimensionValue,
  settledLineMoney,
  type SettledMultiDimension,
  type SettledMultiDimensions,
} from '@/lib/settled-order-summary'
import { cn } from '@/lib/utils'
import type { SettledOrderRow } from '@/types'

const moneyFormat = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})
const quantityFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 })

function money(value: number) {
  return `¥${moneyFormat.format(value)}`
}
function percent(value: number | null) {
  return value == null ? '—' : `${(value * 100).toFixed(1)}%`
}

type MultiMetric = 'profit' | 'revenue' | 'cost' | 'margin' | 'orders' | 'qty' | 'lines'

const METRIC_OPTIONS: { value: MultiMetric; label: string }[] = [
  { value: 'profit', label: '产品毛利' },
  { value: 'revenue', label: '产品实收' },
  { value: 'cost', label: '结算成本' },
  { value: 'margin', label: '毛利率' },
  { value: 'orders', label: '订单数' },
  { value: 'qty', label: '数量' },
]

const FLAT_METRICS: MultiMetric[] = [
  'orders',
  'lines',
  'qty',
  'revenue',
  'cost',
  'profit',
  'margin',
]

interface MultiAgg {
  orderIds: Set<string>
  lineCount: number
  quantity: number
  revenue: number
  cost: number
  profit: number
}

interface MultiGroup {
  key: string
  label: string
  agg: MultiAgg
  rows: MultiRow[]
  cells: Map<string, MultiAgg>
}

interface MultiRow {
  key: string
  label: string
  agg: MultiAgg
  cells: Map<string, MultiAgg>
}

interface MultiColumn {
  key: string
  label: string
  agg: MultiAgg
}

interface MultiLeaf {
  key: string
  labels: string[]
  agg: MultiAgg
}

interface MultiTree {
  groups: MultiGroup[]
  columns: MultiColumn[]
  leaves: MultiLeaf[]
  grand: MultiAgg
  hasRows: boolean
  hasColumns: boolean
}

function emptyAgg(): MultiAgg {
  return {
    orderIds: new Set<string>(),
    lineCount: 0,
    quantity: 0,
    revenue: 0,
    cost: 0,
    profit: 0,
  }
}

function addRow(target: MultiAgg, row: SettledOrderRow) {
  target.orderIds.add(row.order_id)
  target.lineCount += 1
  target.quantity += Number(row.quantity) || 0
  const lineMoney = settledLineMoney(row)
  if (!lineMoney) return
  target.revenue += lineMoney.revenue
  target.cost += lineMoney.cost
  target.profit += lineMoney.revenue - lineMoney.cost
}

function marginOf(agg: MultiAgg): number | null {
  return agg.revenue > 0 ? agg.profit / agg.revenue : null
}

function metricScore(agg: MultiAgg, metric: MultiMetric): number {
  switch (metric) {
    case 'orders':
      return agg.orderIds.size
    case 'lines':
      return agg.lineCount
    case 'qty':
      return agg.quantity
    case 'revenue':
      return agg.revenue
    case 'cost':
      return agg.cost
    case 'margin':
      return marginOf(agg) ?? -1_000_000_000
    default:
      return agg.profit
  }
}

function MetricValue({ agg, metric }: { agg: MultiAgg; metric: MultiMetric }) {
  if (agg.lineCount === 0) {
    return <span className="text-muted-foreground/60">—</span>
  }
  if (metric === 'orders') {
    return agg.orderIds.size > 0 ? (
      <span className="tabular-nums">{quantityFormat.format(agg.orderIds.size)}</span>
    ) : (
      <span className="text-muted-foreground/60">—</span>
    )
  }
  if (metric === 'lines') {
    return <span className="tabular-nums">{quantityFormat.format(agg.lineCount)}</span>
  }
  if (metric === 'qty') {
    return <span className="tabular-nums">{quantityFormat.format(agg.quantity)}</span>
  }
  if (metric === 'margin') {
    return <span className="tabular-nums">{percent(marginOf(agg))}</span>
  }
  const amount =
    metric === 'revenue' ? agg.revenue : metric === 'cost' ? agg.cost : agg.profit
  if (agg.revenue === 0 && agg.cost === 0) {
    return <span className="text-muted-foreground/60">—</span>
  }
  return <span className="tabular-nums">{money(amount)}</span>
}

function dimensionLabel(dimension: SettledMultiDimension): string {
  return SETTLED_MULTI_DIMENSIONS.find((item) => item.key === dimension)?.label ?? dimension
}

function dedupeDimensions(
  next: SettledMultiDimensions,
): SettledMultiDimensions {
  const used = new Set<SettledMultiDimension>()
  const result: SettledMultiDimensions = [next[0], next[1], next[2]]
  result.forEach((dimension, index) => {
    if (!dimension) return
    if (used.has(dimension)) {
      result[index] = null
    } else {
      used.add(dimension)
    }
  })
  if (!result[1]) result[2] = null
  return result
}

export interface SettledOrderMultiViewProps {
  rows: SettledOrderRow[]
  dimensions: SettledMultiDimensions
  periodLabel: string
}

export function SettledOrderMultiView({
  rows,
  dimensions,
  periodLabel,
}: SettledOrderMultiViewProps) {
  const dimensionsKey = dimensions.join('|')
  const [selectedDimensions, setSelectedDimensions] =
    useState<SettledMultiDimensions>(dimensions)
  const [syncedDimensionsKey, setSyncedDimensionsKey] = useState(dimensionsKey)
  const [valueFilters, setValueFilters] = useState<[string[], string[], string[]]>([
    [],
    [],
    [],
  ])
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())
  const [metric, setMetric] = useState<MultiMetric>('profit')
  const [exporting, setExporting] = useState(false)

  if (dimensionsKey !== syncedDimensionsKey) {
    // 筛选提交或浏览器前进/后退后，用地址栏里的维度覆盖本地选择。
    setSyncedDimensionsKey(dimensionsKey)
    setSelectedDimensions(dimensions)
    setValueFilters([[], [], []])
    setCollapsedGroups(new Set())
  }

  function replaceDimensionParams(next: SettledMultiDimensions) {
    const params = new URLSearchParams(window.location.search)
    params.set('view', 'multi')
    params.set('dimension1', next[0])
    if (next[1]) params.set('dimension2', next[1])
    else params.delete('dimension2')
    if (next[2]) params.set('dimension3', next[2])
    else params.delete('dimension3')
    const query = params.toString()
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${query ? `?${query}` : ''}`,
    )
  }

  function updateDimension(index: 0 | 1 | 2, value: SettledMultiDimension | null) {
    if (index === 2 && value && !selectedDimensions[1]) return
    const next: SettledMultiDimensions = [...selectedDimensions]
    if (index === 0 && value) next[0] = value
    if (index === 1) next[1] = value
    if (index === 2) next[2] = value
    if (index === 1 && !value) next[2] = null
    const normalized = dedupeDimensions(next)
    setSelectedDimensions(normalized)
    setValueFilters([[], [], []])
    setCollapsedGroups(new Set())
    replaceDimensionParams(normalized)
  }

  function toggleGroup(key: string) {
    setCollapsedGroups((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const dimensionOptions = useMemo(() => {
    return ([0, 1, 2] as const).map((index) => {
      const dimension = selectedDimensions[index]
      if (!dimension) return []
      const values = new Map<string, string>()
      rows.forEach((row) => {
        const value = settledDimensionValue(row, dimension)
        values.set(value.key, value.label)
      })
      return [...values]
        .map(([value, label]) => ({ value, label }))
        .sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
    })
  }, [rows, selectedDimensions])

  const filteredRows = useMemo(() => {
    return rows.filter((row) =>
      ([0, 1, 2] as const).every((index) => {
        const dimension = selectedDimensions[index]
        if (!dimension) return true
        const selected = valueFilters[index]
        if (selected.length === 0) return true
        return selected.includes(settledDimensionValue(row, dimension).key)
      }),
    )
  }, [rows, selectedDimensions, valueFilters])

  const tree = useMemo<MultiTree>(() => {
    const hasRows = Boolean(selectedDimensions[1])
    const hasColumns = Boolean(selectedDimensions[2])
    const groupIndex = new Map<
      string,
      { group: MultiGroup; rows: Map<string, MultiRow> }
    >()
    const columnIndex = new Map<string, MultiColumn>()
    const leaves = new Map<string, MultiLeaf>()
    const grand = emptyAgg()

    for (const row of filteredRows) {
      const groupValue = settledDimensionValue(row, selectedDimensions[0])
      const rowValue = hasRows
        ? settledDimensionValue(row, selectedDimensions[1] as SettledMultiDimension)
        : null
      const columnValue = hasColumns
        ? settledDimensionValue(row, selectedDimensions[2] as SettledMultiDimension)
        : null
      const rowKey = rowValue?.key ?? ''
      const columnKey = columnValue?.key ?? ''

      let entry = groupIndex.get(groupValue.key)
      if (!entry) {
        entry = {
          group: {
            key: groupValue.key,
            label: groupValue.label,
            agg: emptyAgg(),
            rows: [],
            cells: new Map(),
          },
          rows: new Map(),
        }
        groupIndex.set(groupValue.key, entry)
      }

      let child = entry.rows.get(rowKey)
      if (!child) {
        child = {
          key: rowKey,
          label: rowValue?.label ?? groupValue.label,
          agg: emptyAgg(),
          cells: new Map(),
        }
        entry.rows.set(rowKey, child)
        entry.group.rows.push(child)
      }

      addRow(entry.group.agg, row)
      addRow(child.agg, row)
      addRow(grand, row)

      if (hasColumns) {
        let column = columnIndex.get(columnKey)
        if (!column) {
          column = {
            key: columnKey,
            label: columnValue?.label ?? '—',
            agg: emptyAgg(),
          }
          columnIndex.set(columnKey, column)
        }
        addRow(column.agg, row)

        let groupCell = entry.group.cells.get(columnKey)
        if (!groupCell) {
          groupCell = emptyAgg()
          entry.group.cells.set(columnKey, groupCell)
        }
        addRow(groupCell, row)

        let childCell = child.cells.get(columnKey)
        if (!childCell) {
          childCell = emptyAgg()
          child.cells.set(columnKey, childCell)
        }
        addRow(childCell, row)
      }

      const leafKey = `${groupValue.key}\u0001${rowKey}\u0001${columnKey}`
      let leaf = leaves.get(leafKey)
      if (!leaf) {
        leaf = {
          key: leafKey,
          labels: [
            groupValue.label,
            ...(rowValue ? [rowValue.label] : []),
            ...(columnValue ? [columnValue.label] : []),
          ],
          agg: emptyAgg(),
        }
        leaves.set(leafKey, leaf)
      }
      addRow(leaf.agg, row)
    }

    const score = (agg: MultiAgg) => metricScore(agg, metric)
    const groups = [...groupIndex.values()]
      .map(({ group }) => ({
        ...group,
        rows: [...group.rows].sort((a, b) => {
          if (selectedDimensions[1] === 'period') {
            return a.label.localeCompare(b.label)
          }
          return score(b.agg) - score(a.agg) || b.agg.revenue - a.agg.revenue
        }),
      }))
      .sort((a, b) => {
        if (selectedDimensions[0] === 'period') {
          return b.label.localeCompare(a.label)
        }
        return score(b.agg) - score(a.agg) || b.agg.revenue - a.agg.revenue
      })
    const columns = [...columnIndex.values()].sort((a, b) => {
      if (selectedDimensions[2] === 'period') {
        return a.label.localeCompare(b.label)
      }
      return score(b.agg) - score(a.agg) || b.agg.revenue - a.agg.revenue
    })
    const leafRows = [...leaves.values()].sort(
      (a, b) => score(b.agg) - score(a.agg) || b.agg.revenue - a.agg.revenue,
    )

    return {
      groups,
      columns,
      leaves: leafRows,
      grand,
      hasRows,
      hasColumns,
    }
  }, [filteredRows, selectedDimensions, metric])

  const activeDimensions = selectedDimensions.filter(
    (dimension): dimension is SettledMultiDimension => dimension !== null,
  )
  const activeDimensionLabels = activeDimensions.map(dimensionLabel)

  async function exportMulti() {
    if (exporting || filteredRows.length === 0) return
    setExporting(true)
    const columns = [
      ...activeDimensionLabels,
      '订单数',
      '产品行',
      '数量',
      '产品实收（CNY）',
      '结算成本（CNY）',
      '产品毛利（CNY）',
      '毛利率',
    ]
    const rows = tree.leaves.map((leaf) => [
      ...leaf.labels,
      leaf.agg.orderIds.size,
      leaf.agg.lineCount,
      Number(leaf.agg.quantity.toFixed(4)),
      Number(leaf.agg.revenue.toFixed(4)),
      Number(leaf.agg.cost.toFixed(4)),
      Number(leaf.agg.profit.toFixed(4)),
      percent(marginOf(leaf.agg)),
    ])
    const totalRow = [
      '合计',
      ...Array(Math.max(0, activeDimensionLabels.length - 1)).fill(''),
      tree.grand.orderIds.size,
      tree.grand.lineCount,
      Number(tree.grand.quantity.toFixed(4)),
      Number(tree.grand.revenue.toFixed(4)),
      Number(tree.grand.cost.toFixed(4)),
      Number(tree.grand.profit.toFixed(4)),
      percent(marginOf(tree.grand)),
    ]
    try {
      const response = await fetch('/api/finance/performance/export/xlsx', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: `已结算订单多维总览_${activeDimensionLabels.join('-')}_${periodLabel}.xlsx`,
          sheetName: '多维总览',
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
      link.download = `已结算订单多维总览_${activeDimensionLabels.join('-')}_${periodLabel}.xlsx`
      link.click()
      URL.revokeObjectURL(url)
      toast.success('已导出多维总览')
    } catch {
      toast.error('导出失败，请稍后重试')
    } finally {
      setExporting(false)
    }
  }

  const firstColumnLabel = activeDimensionLabels[0] ?? '维度'
  const colSpan = tree.hasColumns ? tree.columns.length + 2 : 8

  return (
    <section className="space-y-3 rounded-xl border bg-card p-4 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">多维总览</h2>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            第一层维度分组、第二层维度做子行、第三层维度做列，分组可折叠；金额只统计可折算人民币且成本大于
            0 的产品行，沿用上方筛选条件。
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={exporting || filteredRows.length === 0}
          onClick={exportMulti}
        >
          <Download className="mr-1.5 h-4 w-4" />
          {exporting ? '导出中…' : '导出表格'}
        </Button>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        {(['第一层维度（行）', '第二层维度（子行）', '第三层维度（列）'] as const).map(
          (label, index) => (
            <div key={label} className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">{label}</label>
              <Select
                value={selectedDimensions[index] ?? 'none'}
                disabled={index === 2 && !selectedDimensions[1]}
                onValueChange={(value) =>
                  updateDimension(
                    index as 0 | 1 | 2,
                    value === 'none' ? null : (value as SettledMultiDimension),
                  )
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {index > 0 && <SelectItem value="none">不分层</SelectItem>}
                  {SETTLED_MULTI_DIMENSIONS.map((option) => (
                    <SelectItem
                      key={option.key}
                      value={option.key}
                      disabled={selectedDimensions.some(
                        (dimension, position) =>
                          position !== index && dimension === option.key,
                      )}
                    >
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ),
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {selectedDimensions.map((dimension, index) => {
            if (!dimension) return null
            return (
              <div key={`${index}-${dimension}`} className="w-44">
                <MultiSelectFilter
                  allLabel={`全部${dimensionLabel(dimension)}`}
                  options={dimensionOptions[index]}
                  selected={valueFilters[index]}
                  onChange={(values) =>
                    setValueFilters((current) => {
                      const next = [...current] as [string[], string[], string[]]
                      next[index] = values
                      return next
                    })
                  }
                  className="w-full"
                />
              </div>
            )
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">
            {activeDimensionLabels.join(' × ')}
          </span>
          {tree.hasColumns && (
            <div className="inline-flex flex-wrap overflow-hidden rounded-md border">
              {METRIC_OPTIONS.map((option) => (
                <Button
                  key={option.value}
                  type="button"
                  size="sm"
                  variant={metric === option.value ? 'default' : 'ghost'}
                  className="h-8 rounded-none px-2.5 text-xs"
                  onClick={() => setMetric(option.value)}
                >
                  {option.label}
                </Button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="overflow-auto rounded-md border" style={{ maxHeight: 640 }}>
        <table className="w-full min-w-[900px] text-sm">
          <thead className="bg-slate-50 text-left text-xs text-muted-foreground">
            <tr>
              <th className="sticky left-0 top-0 z-30 min-w-48 bg-slate-50 px-4 py-2.5 font-medium">
                {firstColumnLabel}
                {tree.hasRows ? ` / ${activeDimensionLabels[1]}` : ''}
              </th>
              {tree.hasColumns ? (
                <>
                  {tree.columns.map((column) => (
                    <th
                      key={column.key}
                      className="sticky top-0 z-20 whitespace-nowrap bg-slate-50 px-3 py-2.5 text-right font-medium"
                    >
                      {column.label}
                    </th>
                  ))}
                  <th className="sticky top-0 z-20 bg-slate-50 px-3 py-2.5 text-right font-medium">
                    合计
                  </th>
                </>
              ) : (
                <>
                  <th className="sticky top-0 z-20 px-3 py-2.5 text-right font-medium">订单</th>
                  <th className="sticky top-0 z-20 px-3 py-2.5 text-right font-medium">产品行</th>
                  <th className="sticky top-0 z-20 px-3 py-2.5 text-right font-medium">数量</th>
                  <th className="sticky top-0 z-20 px-3 py-2.5 text-right font-medium">产品实收</th>
                  <th className="sticky top-0 z-20 px-3 py-2.5 text-right font-medium">结算成本</th>
                  <th className="sticky top-0 z-20 px-3 py-2.5 text-right font-medium">产品毛利</th>
                  <th className="sticky top-0 z-20 px-4 py-2.5 text-right font-medium">毛利率</th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {tree.groups.map((group) => {
              const collapsed = collapsedGroups.has(group.key)
              const groupContent = (
                <>
                  <td
                    className={cn(
                      'sticky left-0 z-10 px-4 py-2.5',
                      tree.hasRows ? 'bg-muted/40 font-medium' : 'bg-card',
                    )}
                  >
                    {tree.hasRows ? (
                      <span className="inline-flex min-w-0 items-center gap-1">
                        {collapsed ? (
                          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        )}
                        <span className="truncate">{group.label}</span>
                      </span>
                    ) : (
                      <span className="font-medium">{group.label}</span>
                    )}
                  </td>
                  {tree.hasColumns ? (
                    <>
                      {tree.columns.map((column) => (
                        <td
                          key={column.key}
                          className="px-3 py-2.5 text-right align-middle"
                        >
                          <MetricValue
                            agg={group.cells.get(column.key) ?? emptyAgg()}
                            metric={metric}
                          />
                        </td>
                      ))}
                      <td className="px-3 py-2.5 text-right align-middle font-medium">
                        <MetricValue agg={group.agg} metric={metric} />
                      </td>
                    </>
                  ) : (
                    FLAT_METRICS.map((item) => (
                      <td
                        key={item}
                        className={cn(
                          'px-3 py-2.5 text-right align-middle',
                          (item === 'profit' || item === 'margin') && 'font-medium',
                          item === 'margin' && 'pr-4',
                        )}
                      >
                        <MetricValue agg={group.agg} metric={item} />
                      </td>
                    ))
                  )}
                </>
              )

              return (
                <Fragment key={group.key}>
                  {tree.hasRows ? (
                    <tr
                      className="cursor-pointer border-t bg-muted/40 outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                      title={collapsed ? '展开' : '折叠'}
                      tabIndex={0}
                      aria-expanded={!collapsed}
                      onClick={() => toggleGroup(group.key)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          toggleGroup(group.key)
                        }
                      }}
                    >
                      {groupContent}
                    </tr>
                  ) : (
                    <tr className="border-t">{groupContent}</tr>
                  )}

                  {tree.hasRows &&
                    !collapsed &&
                    group.rows.map((row) => (
                      <tr key={row.key} className="border-t">
                        <td className="sticky left-0 z-10 bg-card py-2.5 pl-8 pr-4">
                          <span className="truncate">{row.label}</span>
                        </td>
                        {tree.hasColumns ? (
                          <>
                            {tree.columns.map((column) => (
                              <td
                                key={column.key}
                                className="px-3 py-2.5 text-right align-middle"
                              >
                                <MetricValue
                                  agg={row.cells.get(column.key) ?? emptyAgg()}
                                  metric={metric}
                                />
                              </td>
                            ))}
                            <td className="px-3 py-2.5 text-right align-middle font-medium">
                              <MetricValue agg={row.agg} metric={metric} />
                            </td>
                          </>
                        ) : (
                          FLAT_METRICS.map((item) => (
                            <td
                              key={item}
                              className={cn(
                                'px-3 py-2.5 text-right align-middle',
                                (item === 'profit' || item === 'margin') && 'font-medium',
                                item === 'margin' && 'pr-4',
                              )}
                            >
                              <MetricValue agg={row.agg} metric={item} />
                            </td>
                          ))
                        )}
                      </tr>
                    ))}
                </Fragment>
              )
            })}
            {tree.groups.length === 0 && (
              <tr>
                <td colSpan={colSpan} className="py-12 text-center text-muted-foreground">
                  暂无符合筛选条件的数据
                </td>
              </tr>
            )}
          </tbody>
          <tfoot className="border-t bg-slate-50/80">
            <tr>
              <td className="sticky bottom-0 left-0 z-20 bg-slate-50 px-4 py-2.5 font-semibold">
                总计
              </td>
              {tree.hasColumns ? (
                <>
                  {tree.columns.map((column) => (
                    <td
                      key={column.key}
                      className="sticky bottom-0 z-10 bg-slate-50 px-3 py-2.5 text-right font-medium"
                    >
                      <MetricValue agg={column.agg} metric={metric} />
                    </td>
                  ))}
                  <td className="sticky bottom-0 z-10 bg-slate-50 px-3 py-2.5 text-right font-semibold">
                    <MetricValue agg={tree.grand} metric={metric} />
                  </td>
                </>
              ) : (
                FLAT_METRICS.map((item) => (
                  <td
                    key={item}
                    className={cn(
                      'sticky bottom-0 z-10 bg-slate-50 px-3 py-2.5 text-right font-semibold',
                      item === 'margin' && 'pr-4',
                    )}
                  >
                    <MetricValue agg={tree.grand} metric={item} />
                  </td>
                ))
              )}
            </tr>
          </tfoot>
        </table>
      </div>

      <p className="text-xs leading-6 text-muted-foreground">
        订单数在当前分组、子行或单元格内按订单去重；同一订单跨多个子行/列出现时，各子行分别计入、总计只算一次。
        毛利用产品实收减结算成本，不扣运费、提成与手续费；缺汇率、缺实收或成本为 0
        的产品行仍计入订单与数量，但不进入金额和毛利率。
      </p>
    </section>
  )
}
