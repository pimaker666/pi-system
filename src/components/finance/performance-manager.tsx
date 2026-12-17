'use client'

import { Fragment, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Check, ChevronDown, ChevronRight, ChevronsUpDown, Download } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DateRangePicker } from '@/components/shared/date-range-picker'
import { CustomerCohortDashboard } from '@/components/finance/customer-cohort-dashboard'
import { ShopGroupYearCharts } from '@/components/finance/performance-shop-group-year-charts'
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { SHIPPING_LABELS } from '@/lib/daily-orders'
import { formatCny } from '@/lib/finance'
import { cn, formatCurrency } from '@/lib/utils'
import {
  getBusinessPerformanceMultiDimension,
  type BusinessPerformanceFilters,
} from '@/lib/actions/business-orders'
import type {
  BusinessPerformanceCustomerCohortRow,
  BusinessPerformanceDimension,
  BusinessPerformanceGroupBy,
  BusinessPerformanceGroupRow,
  BusinessPerformanceMonthlyOverviewRow,
  BusinessPerformanceMultiDimensionRow,
  BusinessPerformanceNewCustomerFirstYearRow,
  BusinessPerformanceProductRow,
  BusinessPerformanceProductSource,
  BusinessPerformanceShopGroup,
  BusinessPerformanceSummary,
  DailyOrderShippingCategory,
} from '@/types'

interface Option {
  value: string
  label: string
}

interface PerformanceManagerProps {
  summary: BusinessPerformanceSummary
  groupRowsByGroupBy: Partial<Record<BusinessPerformanceGroupBy, BusinessPerformanceGroupRow[]>>
  productRowsBySource: Partial<Record<BusinessPerformanceProductSource, BusinessPerformanceProductRow[]>>
  multiDimensionRows: BusinessPerformanceMultiDimensionRow[]
  customerCohortRows: BusinessPerformanceCustomerCohortRow[]
  newCustomerFirstYearRows: BusinessPerformanceNewCustomerFirstYearRow[]
  newCustomerWindow: { from: string; to: string }
  newCustomerWindowExplicit: boolean
  multiDimensions: [BusinessPerformanceDimension, BusinessPerformanceDimension | null, BusinessPerformanceDimension | null]
  groupBy: BusinessPerformanceGroupBy
  filters: BusinessPerformanceFilters
  dateRangeExplicit: boolean
  receivedRangeExplicit: boolean
  salespeople: Option[]
  shops: Option[]
  productGroups: Option[]
  shopGroups: BusinessPerformanceShopGroup[]
  selectedShopGroupId?: string
  monthlyOverviewRows: BusinessPerformanceMonthlyOverviewRow[]
  yearKey: string
  canViewProfit: boolean
}

const GROUP_TABS: { value: BusinessPerformanceGroupBy; label: string }[] = [
  { value: 'salesperson', label: '业务' },
  { value: 'shop', label: '渠道' },
  { value: 'date', label: '日期' },
  { value: 'month', label: '月份' },
  { value: 'product_group', label: '产品品类' },
  { value: 'shipping_category', label: '发货分类' },
  { value: 'country', label: '国家' },
  { value: 'catalog_product', label: '普通产品' },
  { value: 'custom_product', label: '定制产品' },
]

const GROUP_COLUMN_LABELS: Record<BusinessPerformanceGroupBy, string> = {
  salesperson: '业务',
  shop: '渠道',
  date: '日期',
  month: '月份',
  product_group: '产品品类',
  shipping_category: '发货分类',
  country: '国家',
  catalog_product: '普通产品',
  custom_product: '定制产品',
}

const SHIPPING_OPTIONS: Option[] = [
  { value: 'custom', label: SHIPPING_LABELS.custom },
  { value: 'stock', label: SHIPPING_LABELS.stock },
  { value: 'sample', label: SHIPPING_LABELS.sample },
  { value: 'custom_sample', label: SHIPPING_LABELS.custom_sample },
  { value: 'purchase', label: SHIPPING_LABELS.purchase },
]

const DIMENSION_OPTIONS: { value: BusinessPerformanceDimension; label: string }[] = [
  { value: 'salesperson', label: '业务' },
  { value: 'shop', label: '渠道' },
  { value: 'country', label: '国家' },
  { value: 'product', label: '产品' },
  { value: 'product_group', label: '产品品类' },
  { value: 'shipping_category', label: '发货分类' },
  { value: 'date', label: '日期' },
  { value: 'month', label: '月份' },
]

function formatUsd(amount: number) {
  return formatCurrency(amount, 'USD')
}

// 业绩页两个汇总板块统一整数展示（四舍五入，不保留小数）。
const wholeNumberFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

function roundWhole(value: number) {
  return Number.isFinite(value) ? Math.round(value) : 0
}

function formatCnyWhole(value: number) {
  return Number.isFinite(value) ? `¥${wholeNumberFormat.format(Math.round(value))}` : '—'
}

function formatUsdWhole(value: number) {
  return Number.isFinite(value) ? `$${wholeNumberFormat.format(Math.round(value))}` : '—'
}

function formatQuantityWhole(value: number) {
  return Number.isFinite(value) ? wholeNumberFormat.format(Math.round(value)) : '—'
}

function normalizeCurrency(currency?: string | null): 'CNY' | 'USD' {
  return currency?.toUpperCase() === 'USD' ? 'USD' : 'CNY'
}

function currencyLabel(currency?: string | null) {
  return normalizeCurrency(currency) === 'USD' ? '美元' : '人民币'
}

function ratioPercentText(received: number, total: number) {
  if (!Number.isFinite(received) || !Number.isFinite(total) || total <= 0) return '—'
  return `${((received / total) * 100).toFixed(1)}%`
}

function ratioPercentWidth(received: number, total: number) {
  if (!Number.isFinite(received) || !Number.isFinite(total) || total <= 0) return 0
  return Math.max(0, Math.min(100, (received / total) * 100))
}

function KpiProgressRow({
  label,
  received,
  total,
  usd = false,
}: {
  label: string
  received: number
  total: number
  usd?: boolean
}) {
  const width = ratioPercentWidth(received, total)
  return (
    <div className="mt-1.5 flex items-center gap-1.5">
      <span className="w-[34px] shrink-0 text-[10.5px] text-muted-foreground">{label}</span>
      <span className="h-[5px] flex-1 overflow-hidden rounded-full bg-slate-100">
        <i
          className={cn(
            'block h-full rounded-full',
            usd
              ? 'bg-gradient-to-r from-blue-400 to-blue-600'
              : 'bg-gradient-to-r from-green-500 to-emerald-500',
          )}
          style={{ width: `${width}%` }}
        />
      </span>
      <em className="w-10 shrink-0 text-right text-[10.5px] not-italic tabular-nums text-slate-600">
        {ratioPercentText(received, total)}
      </em>
    </div>
  )
}

function multiDimensionValue(
  row: BusinessPerformanceMultiDimensionRow,
  index: 0 | 1 | 2,
): Option | null {
  const key = index === 0
    ? row.dimension_1_key
    : index === 1
      ? row.dimension_2_key
      : row.dimension_3_key
  const label = index === 0
    ? row.dimension_1_label
    : index === 1
      ? row.dimension_2_label
      : row.dimension_3_label

  return key === null || label === null ? null : { value: key, label }
}

type MultiMetric = 'amount' | 'orders' | 'qty'

const MULTI_METRIC_LABELS: Record<MultiMetric, string> = {
  amount: '销售额',
  orders: '订单数',
  qty: '销售数量',
}

interface MultiAgg {
  orders: number
  qty: number
  cny: number
  usd: number
}

interface MultiTreeRow {
  key: string
  label: string
  agg: MultiAgg
  cells: Map<string, MultiAgg>
}

interface MultiTreeGroup {
  key: string
  label: string
  agg: MultiAgg
  rows: MultiTreeRow[]
  cells: Map<string, MultiAgg>
}

interface MultiTreeColumn {
  key: string
  label: string
  agg: MultiAgg
}

interface MultiTree {
  groups: MultiTreeGroup[]
  columns: MultiTreeColumn[]
  grand: MultiAgg
  hasRows: boolean
  hasColumns: boolean
}

function emptyMultiAgg(): MultiAgg {
  return { orders: 0, qty: 0, cny: 0, usd: 0 }
}

function addMultiAgg(target: MultiAgg, row: BusinessPerformanceMultiDimensionRow) {
  target.orders += Number(row.order_count)
  target.qty += Number(row.sales_quantity)
  target.cny += Number(row.sales_amount_cny)
  target.usd += Number(row.sales_amount_usd)
}

const EMPTY_MULTI_AGG = emptyMultiAgg()

function multiMetricScore(agg: MultiAgg, metric: MultiMetric, rate: number | null) {
  if (metric === 'orders') return agg.orders
  if (metric === 'qty') return agg.qty
  // 有汇率时按折合人民币排序；没有汇率时退回订单数，避免 USD 行被低估。
  return rate ? agg.cny + agg.usd * rate : agg.orders
}

function MultiMetricValue({
  cell,
  metric,
  rate,
  inverted = false,
}: {
  cell: MultiAgg
  metric: MultiMetric
  rate: number | null
  /** 深色表尾（总计行）使用浅色文字，保证对比度。 */
  inverted?: boolean
}) {
  const emptyClass = inverted ? 'text-slate-300' : 'text-muted-foreground/60'
  if (metric === 'orders') {
    return (
      <span className={cell.orders > 0 ? 'tabular-nums' : emptyClass}>
        {cell.orders > 0 ? wholeNumberFormat.format(cell.orders) : '—'}
      </span>
    )
  }
  if (metric === 'qty') {
    return (
      <span className={cell.qty > 0 ? 'tabular-nums' : emptyClass}>
        {cell.qty > 0 ? formatQuantityWhole(cell.qty) : '—'}
      </span>
    )
  }
  if (rate) {
    const converted = cell.cny + cell.usd * rate
    return (
      <span className={converted > 0 ? 'tabular-nums' : emptyClass}>
        {converted > 0 ? formatCnyWhole(converted) : '—'}
      </span>
    )
  }
  if (cell.cny <= 0 && cell.usd <= 0) {
    return <span className={emptyClass}>—</span>
  }
  // 只有一种币种时直接按当前单元格字号展示，避免单币种金额被当成次要小字。
  if (cell.cny <= 0) {
    return <span className="tabular-nums">{formatUsdWhole(cell.usd)}</span>
  }
  if (cell.usd <= 0) {
    return <span className="tabular-nums">{formatCnyWhole(cell.cny)}</span>
  }
  return (
    <span className="flex flex-col items-end leading-5">
      <span className="tabular-nums">{formatCnyWhole(cell.cny)}</span>
      <span
        className={cn(
          'text-[13px] font-normal tabular-nums',
          inverted ? 'text-[#cbd8ea]' : 'text-muted-foreground',
        )}
      >
        {formatUsdWhole(cell.usd)}
      </span>
    </span>
  )
}

function MultiSelect({
  options,
  value,
  onChange,
  placeholder,
  className,
}: {
  options: Option[]
  value: string[]
  onChange: (value: string[]) => void
  placeholder: string
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const selectedLabels = options
    .filter((option) => value.includes(option.value))
    .map((option) => option.label)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className={cn('w-full justify-between font-normal', className)}
        >
          <span className="truncate">
            {selectedLabels.length > 0 ? selectedLabels.join('、') : placeholder}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[240px] p-0">
        <Command>
          <CommandInput placeholder="搜索..." />
          <CommandList>
            <CommandEmpty>无匹配选项</CommandEmpty>
            <CommandGroup>
              {options.map((option) => {
                const selected = value.includes(option.value)
                return (
                  <CommandItem
                    key={option.value}
                    value={option.value}
                    onSelect={() => {
                      onChange(
                        selected
                          ? value.filter((item) => item !== option.value)
                          : [...value, option.value],
                      )
                    }}
                  >
                    <div
                      className={cn(
                        'mr-2 flex h-4 w-4 items-center justify-center rounded-sm border',
                        selected && 'bg-primary border-primary',
                      )}
                    >
                      {selected && (
                        <Check className="h-3 w-3 text-primary-foreground" />
                      )}
                    </div>
                    <span>{option.label}</span>
                  </CommandItem>
                )
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

function ProductPerformanceTable({ rows }: { rows: BusinessPerformanceProductRow[] }) {
  const hasUnsettled = rows.some(
    (row) => row.unsettled_line_count > 0 || row.missing_exchange_rate_line_count > 0,
  )
  return (
    <div className="overflow-x-auto rounded-md border">
      <Table className="min-w-[1300px]">
        <TableHeader>
          <TableRow>
            <TableHead>产品</TableHead>
            <TableHead className="text-right">销售数量</TableHead>
            <TableHead className="text-right">销售金额（CNY）</TableHead>
            {hasUnsettled && <TableHead className="text-right">销售金额（USD）</TableHead>}
            <TableHead className="text-right">平均客单价（CNY）</TableHead>
            {hasUnsettled && <TableHead className="text-right">平均客单价（USD）</TableHead>}
            <TableHead className="text-right">产品总成本（CNY）</TableHead>
            <TableHead className="text-right">产品总利润（CNY）</TableHead>
            <TableHead>结算状态</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const settled = row.unsettled_line_count === 0 && row.missing_exchange_rate_line_count === 0
            const cnySalesAmount = hasUnsettled ? row.sales_amount_cny : row.settled_sales_amount_cny
            const cnyAverage = hasUnsettled
              ? (row.sales_quantity ? row.sales_amount_cny / row.sales_quantity : 0)
              : (row.settled_quantity ? row.settled_sales_amount_cny / row.settled_quantity : 0)
            const usdAverage = row.sales_quantity ? row.sales_amount_usd / row.sales_quantity : 0
            return (
              <TableRow key={row.product_key}>
                <TableCell>
                  <div className="font-medium">{row.product_name}</div>
                  {row.product_sku && <div className="text-xs text-muted-foreground">{row.product_sku}</div>}
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatQuantityWhole(row.sales_quantity)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatCnyWhole(cnySalesAmount)}</TableCell>
                {hasUnsettled && <TableCell className="text-right tabular-nums">{formatUsdWhole(row.sales_amount_usd)}</TableCell>}
                <TableCell className="text-right tabular-nums">{formatCnyWhole(cnyAverage)}</TableCell>
                {hasUnsettled && <TableCell className="text-right tabular-nums">{formatUsdWhole(usdAverage)}</TableCell>}
                <TableCell className="text-right tabular-nums">
                  {row.settled_product_cost_cny === null ? '—' : formatCnyWhole(row.settled_product_cost_cny)}
                </TableCell>
                <TableCell className="text-right tabular-nums font-medium text-green-700">
                  {row.settled_product_profit_cny === null ? '—' : formatCnyWhole(row.settled_product_profit_cny)}
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">
                  {settled
                    ? '已结清'
                    : row.missing_exchange_rate_line_count > 0
                      ? '待补结清汇率'
                      : `含 ${row.unsettled_line_count} 条未结算行`}
                </TableCell>
              </TableRow>
            )
          })}
          {rows.length === 0 && (
            <TableRow>
              <TableCell colSpan={hasUnsettled ? 9 : 7} className="py-12 text-center text-muted-foreground">暂无符合筛选条件的数据</TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  )
}

const EMPTY_GROUP_ROWS: BusinessPerformanceGroupRow[] = []
const EMPTY_PRODUCT_ROWS: BusinessPerformanceProductRow[] = []

export function PerformanceManager({
  summary,
  groupRowsByGroupBy,
  productRowsBySource,
  multiDimensionRows,
  customerCohortRows,
  newCustomerFirstYearRows,
  newCustomerWindow,
  newCustomerWindowExplicit,
  multiDimensions,
  groupBy,
  filters,
  dateRangeExplicit,
  receivedRangeExplicit,
  salespeople,
  shops,
  productGroups,
  shopGroups,
  selectedShopGroupId,
  monthlyOverviewRows,
  yearKey,
  canViewProfit,
}: PerformanceManagerProps) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [activeGroupBy, setActiveGroupBy] = useState<BusinessPerformanceGroupBy>(groupBy)
  const [serverGroupBy, setServerGroupBy] = useState<BusinessPerformanceGroupBy>(groupBy)
  if (groupBy !== serverGroupBy) {
    // 浏览器前进/后退会带来新的服务端 groupBy，需要让本地切换状态跟上。
    setServerGroupBy(groupBy)
    setActiveGroupBy(groupBy)
  }
  const [activeShopGroupId, setActiveShopGroupId] = useState(selectedShopGroupId ?? '')
  const [serverShopGroupId, setServerShopGroupId] = useState(selectedShopGroupId ?? '')
  if ((selectedShopGroupId ?? '') !== serverShopGroupId) {
    // 前进/后退或提交筛选后，让店铺分组页签与 URL 条件保持一致。
    setServerShopGroupId(selectedShopGroupId ?? '')
    setActiveShopGroupId(selectedShopGroupId ?? '')
  }
  const selectedShopGroup = shopGroups.find((group) => group.shop_group_id === activeShopGroupId)
  const scopeCurrency = selectedShopGroup ? normalizeCurrency(selectedShopGroup.currency) : null
  const scopeLabel = selectedShopGroup
    ? `${selectedShopGroup.shop_group_name} · ${currencyLabel(selectedShopGroup.currency)}`
    : '全部部门'
  const groupRows = groupRowsByGroupBy[activeGroupBy] ?? EMPTY_GROUP_ROWS
  const productRows =
    activeGroupBy === 'catalog_product'
      ? productRowsBySource.catalog ?? EMPTY_PRODUCT_ROWS
      : activeGroupBy === 'custom_product'
        ? productRowsBySource.custom ?? EMPTY_PRODUCT_ROWS
        : EMPTY_PRODUCT_ROWS

  const [dateFrom, setDateFrom] = useState(filters.dateFrom ?? '')
  const [dateTo, setDateTo] = useState(filters.dateTo ?? '')
  const [receivedFrom, setReceivedFrom] = useState(filters.receivedFrom ?? '')
  const [receivedTo, setReceivedTo] = useState(filters.receivedTo ?? '')
  // 两个日期筛选互不牵连：只改一侧时，未主动选过的另一侧自动放开为不限。
  const [orderRangeTouched, setOrderRangeTouched] = useState(dateRangeExplicit)
  const [receivedRangeTouched, setReceivedRangeTouched] = useState(receivedRangeExplicit)
  const [orderPickerVersion, setOrderPickerVersion] = useState(0)
  const [receivedPickerVersion, setReceivedPickerVersion] = useState(0)
  const dateStateKey = `${filters.dateFrom ?? ''}|${filters.dateTo ?? ''}|${filters.receivedFrom ?? ''}|${filters.receivedTo ?? ''}`
  const [syncedDateKey, setSyncedDateKey] = useState(dateStateKey)
  if (dateStateKey !== syncedDateKey) {
    // 服务端返回了新口径（筛选提交、清空、前进/后退），本地状态与日期控件同步跟上。
    setSyncedDateKey(dateStateKey)
    setDateFrom(filters.dateFrom ?? '')
    setDateTo(filters.dateTo ?? '')
    setReceivedFrom(filters.receivedFrom ?? '')
    setReceivedTo(filters.receivedTo ?? '')
    setOrderRangeTouched(dateRangeExplicit)
    setReceivedRangeTouched(receivedRangeExplicit)
    setOrderPickerVersion((value) => value + 1)
    setReceivedPickerVersion((value) => value + 1)
  }
  const [selectedSalespeople, setSelectedSalespeople] = useState(
    filters.salespersonIds ?? [],
  )
  const [selectedShops, setSelectedShops] = useState(filters.shopIds ?? [])
  const [selectedProductGroups, setSelectedProductGroups] = useState(
    filters.productGroupIds ?? [],
  )
  const [selectedShipping, setSelectedShipping] = useState(
    filters.shippingCategories ?? [],
  )
  const [exchangeRate, setExchangeRate] = useState('')
  const [selectedDimensions, setSelectedDimensions] = useState(multiDimensions)
  const [selectedDimensionValues, setSelectedDimensionValues] = useState<[string[], string[], string[]]>([[], [], []])
  const [multiMetric, setMultiMetric] = useState<MultiMetric>('amount')
  const [collapsedMultiGroups, setCollapsedMultiGroups] = useState<Set<string>>(new Set())
  // 维度切换改为前端取数：不再整页跳转，保留滚动位置与折叠状态。
  const [multiRowsState, setMultiRowsState] = useState(multiDimensionRows)
  const [syncedMultiRows, setSyncedMultiRows] = useState(multiDimensionRows)
  const [multiPending, startMultiTransition] = useTransition()
  const multiRequestRef = useRef(0)
  // 记录最近一次成功展示的维度与数据，请求失败时回退到这里而不是上一次点击。
  const lastGoodMultiRef = useRef<{
    dimensions: [BusinessPerformanceDimension, BusinessPerformanceDimension | null, BusinessPerformanceDimension | null]
    rows: BusinessPerformanceMultiDimensionRow[]
  }>({ dimensions: multiDimensions, rows: multiDimensionRows })
  if (multiDimensionRows !== syncedMultiRows) {
    // 筛选条件变更后服务端回传新的多维行，覆盖本地维度切换结果。
    setSyncedMultiRows(multiDimensionRows)
    setMultiRowsState(multiDimensionRows)
  }
  useEffect(() => {
    // 服务端数据更新后，丢弃仍在途中的旧维度请求，并把这份数据记为最新的正确状态。
    multiRequestRef.current += 1
    lastGoodMultiRef.current = { dimensions: multiDimensions, rows: multiDimensionRows }
  }, [multiDimensionRows, multiDimensions])
  useEffect(() => {
    // 前进/后退或筛选导航后，让维度选择与服务端 URL 口径保持一致。
    setSelectedDimensions(multiDimensions)
  }, [multiDimensions])
  const [exporting, setExporting] = useState<'group' | 'multi' | null>(null)

  const rate = useMemo(() => {
    const value = Number(exchangeRate)
    return Number.isFinite(value) && value > 0 ? value : null
  }, [exchangeRate])
  const isProductView = activeGroupBy === 'catalog_product' || activeGroupBy === 'custom_product'
  // 单部门聚焦本部门币种：未填汇率时明细/导出只展示该币种列；填写汇率后仍统一折合 CNY。
  const showCnyColumns = rate ? true : scopeCurrency !== 'USD'
  const showUsdColumns = !rate && scopeCurrency !== 'CNY'

  function buildUrl(overrides: {
    groupBy?: BusinessPerformanceGroupBy
    shopGroupId?: string
    dimensions?: [BusinessPerformanceDimension, BusinessPerformanceDimension | null, BusinessPerformanceDimension | null]
  } = {}) {
    const params = new URLSearchParams()
    const shopGroupId = overrides.shopGroupId !== undefined ? overrides.shopGroupId : activeShopGroupId
    if (shopGroupId) params.set('shopGroup', shopGroupId)
    if (dateFrom) params.set('dateFrom', dateFrom)
    if (dateTo) params.set('dateTo', dateTo)
    if (receivedFrom) params.set('receivedFrom', receivedFrom)
    if (receivedTo) params.set('receivedTo', receivedTo)
    if (!dateFrom && !dateTo && !receivedFrom && !receivedTo) {
      // 显式清空两个日期筛选时，避免服务端回落到「默认本月」。
      params.set('allDates', '1')
    }
    if (selectedSalespeople.length > 0) {
      params.set('salesperson', selectedSalespeople.join(','))
    }
    if (selectedShops.length > 0) {
      params.set('shop', selectedShops.join(','))
    }
    if (selectedProductGroups.length > 0) {
      params.set('productGroup', selectedProductGroups.join(','))
    }
    if (selectedShipping.length > 0) {
      params.set('shipping', selectedShipping.join(','))
    }
    params.set('groupBy', overrides.groupBy ?? activeGroupBy)
    const dimensions = overrides.dimensions ?? selectedDimensions
    params.set('dimension1', dimensions[0])
    if (dimensions[1]) params.set('dimension2', dimensions[1])
    if (dimensions[2]) params.set('dimension3', dimensions[2])
    const qs = params.toString()
    return `/finance/performance${qs ? `?${qs}` : ''}`
  }

  function navigate(url: string) {
    startTransition(() => {
      router.push(url, { scroll: false })
    })
  }

  function applyShopGroup(nextId: string) {
    const normalized = nextId === 'all' ? '' : nextId
    if (normalized === activeShopGroupId) return
    setActiveShopGroupId(normalized)
    navigate(buildUrl({ shopGroupId: normalized }))
  }

  // 切换维度只改变展示口径，数据已在首屏一次取全；只同步地址栏，不回服务端。
  function switchGroupBy(value: BusinessPerformanceGroupBy) {
    if (value === activeGroupBy) return
    setActiveGroupBy(value)
    window.history.replaceState(null, '', buildUrl({ groupBy: value }))
  }

  function clearFilters() {
    // 清空全部条件，两个日期也一并回到「全部」；allDates 防止服务端回落到默认本月。
    setDateFrom('')
    setDateTo('')
    setReceivedFrom('')
    setReceivedTo('')
    setOrderRangeTouched(false)
    setReceivedRangeTouched(false)
    setOrderPickerVersion((value) => value + 1)
    setReceivedPickerVersion((value) => value + 1)
    setSelectedSalespeople([])
    setSelectedShops([])
    setSelectedProductGroups([])
    setSelectedShipping([])
    setActiveShopGroupId('')
    navigate('/finance/performance?allDates=1')
  }

  function replaceDimensionParams(dimensions: [
    BusinessPerformanceDimension,
    BusinessPerformanceDimension | null,
    BusinessPerformanceDimension | null,
  ]) {
    const params = new URLSearchParams(window.location.search)
    params.set('dimension1', dimensions[0])
    if (dimensions[1]) params.set('dimension2', dimensions[1])
    else params.delete('dimension2')
    if (dimensions[2]) params.set('dimension3', dimensions[2])
    else params.delete('dimension3')
    const query = params.toString()
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}`)
  }

  function updateDimension(index: 0 | 1 | 2, value: BusinessPerformanceDimension | null) {
    if (index === 2 && value && !selectedDimensions[1]) return
    const previous = selectedDimensions
    const next = [...previous] as [
      BusinessPerformanceDimension,
      BusinessPerformanceDimension | null,
      BusinessPerformanceDimension | null,
    ]
    if (index === 0 && value) next[0] = value
    if (index === 1) next[1] = value
    if (index === 2) next[2] = value
    // 第三层依附第二层：取消第二层时一并清空第三层。
    if (index === 1 && !value) next[2] = null

    const used = new Set<BusinessPerformanceDimension>()
    next.forEach((dimension, position) => {
      if (!dimension) return
      if (used.has(dimension)) next[position] = null
      else used.add(dimension)
    })
    setSelectedDimensions(next)
    setSelectedDimensionValues([[], [], []])
    setCollapsedMultiGroups(new Set())
    // 只更新地址栏，不触发整页导航，避免 loading 骨架把页面滚动位置顶回顶部。
    replaceDimensionParams(next)

    const requestId = ++multiRequestRef.current
    startMultiTransition(async () => {
      try {
        const result = await getBusinessPerformanceMultiDimension(next, filters)
        if (requestId !== multiRequestRef.current) return
        if (!result.ok || !result.data) {
          toast.error(result.error || '多维销售总览读取失败')
          const lastGood = lastGoodMultiRef.current
          setSelectedDimensions(lastGood.dimensions)
          setMultiRowsState(lastGood.rows)
          replaceDimensionParams(lastGood.dimensions)
          return
        }
        lastGoodMultiRef.current = { dimensions: next, rows: result.data }
        setMultiRowsState(result.data)
      } catch {
        if (requestId !== multiRequestRef.current) return
        toast.error('多维销售总览读取失败，请重试')
        const lastGood = lastGoodMultiRef.current
        setSelectedDimensions(lastGood.dimensions)
        setMultiRowsState(lastGood.rows)
        replaceDimensionParams(lastGood.dimensions)
      }
    })
  }

  function toggleMultiGroup(key: string) {
    setCollapsedMultiGroups((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const multiDimensionOptions = useMemo(() => {
    return ([0, 1, 2] as const).map((index) => {
      if (!selectedDimensions[index]) return []
      const values = new Map<string, string>()
      multiRowsState.forEach((row) => {
        const value = multiDimensionValue(row, index)
        if (value) values.set(value.value, value.label)
      })
      return [...values].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
    })
  }, [multiRowsState, selectedDimensions])

  const filteredMultiDimensionRows = useMemo(() => {
    return multiRowsState.filter((row) => {
      return ([0, 1, 2] as const).every((index) => {
        const selected = selectedDimensionValues[index]
        return selected.length === 0 || selected.includes(multiDimensionValue(row, index)?.value ?? '')
      })
    })
  }, [multiRowsState, selectedDimensionValues])

  // 树形汇总：第一层维度做分组行，第二层维度做分组内的明细行，第三层维度做列。
  // 每个分组末尾给「汇总」行，表尾给「总计」；顺序按当前指标降序，切换汇率后重新计算。
  const multiTree = useMemo<MultiTree>(() => {
    const hasRows = Boolean(selectedDimensions[1])
    const hasColumns = Boolean(selectedDimensions[2])
    const groupIndex = new Map<
      string,
      { group: MultiTreeGroup; rows: Map<string, MultiTreeRow> }
    >()
    const columnIndex = new Map<string, MultiTreeColumn>()
    const grand = emptyMultiAgg()

    for (const row of filteredMultiDimensionRows) {
      const groupValue = multiDimensionValue(row, 0)
      if (!groupValue) continue
      const rowValue = hasRows ? multiDimensionValue(row, 1) : null
      const columnValue = hasColumns ? multiDimensionValue(row, 2) : null
      const rowKey = rowValue?.value ?? ''
      const columnKey = columnValue?.value ?? ''

      let entry = groupIndex.get(groupValue.value)
      if (!entry) {
        entry = {
          group: {
            key: groupValue.value,
            label: groupValue.label,
            agg: emptyMultiAgg(),
            rows: [],
            cells: new Map(),
          },
          rows: new Map(),
        }
        groupIndex.set(groupValue.value, entry)
      }
      let child = entry.rows.get(rowKey)
      if (!child) {
        child = {
          key: rowKey,
          label: rowValue?.label ?? groupValue.label,
          agg: emptyMultiAgg(),
          cells: new Map(),
        }
        entry.rows.set(rowKey, child)
        entry.group.rows.push(child)
      }

      addMultiAgg(entry.group.agg, row)
      addMultiAgg(child.agg, row)
      addMultiAgg(grand, row)

      if (hasColumns) {
        let column = columnIndex.get(columnKey)
        if (!column) {
          column = { key: columnKey, label: columnValue?.label ?? '—', agg: emptyMultiAgg() }
          columnIndex.set(columnKey, column)
        }
        addMultiAgg(column.agg, row)

        let groupCell = entry.group.cells.get(columnKey)
        if (!groupCell) {
          groupCell = emptyMultiAgg()
          entry.group.cells.set(columnKey, groupCell)
        }
        addMultiAgg(groupCell, row)

        let childCell = child.cells.get(columnKey)
        if (!childCell) {
          childCell = emptyMultiAgg()
          child.cells.set(columnKey, childCell)
        }
        addMultiAgg(childCell, row)
      }
    }

    const score = (agg: MultiAgg) => multiMetricScore(agg, multiMetric, rate)
    const groups = [...groupIndex.values()]
      .map(({ group }) => ({
        ...group,
        rows: [...group.rows].sort((a, b) => score(b.agg) - score(a.agg)),
      }))
      .sort((a, b) => score(b.agg) - score(a.agg))
    const columns = [...columnIndex.values()].sort((a, b) => score(b.agg) - score(a.agg))

    return { groups, columns, grand, hasRows, hasColumns }
  }, [filteredMultiDimensionRows, selectedDimensions, multiMetric, rate])

  const consolidatedOrderTotal = rate
    ? summary.order_total_cny_native + summary.order_total_usd * rate
    : null
  const consolidatedReceived = rate
    ? summary.received_cny_native + summary.received_usd * rate
    : null
  const consolidatedOutstanding = rate
    ? summary.outstanding_cny_native + summary.outstanding_usd * rate
    : null

  const sortedRows = useMemo(() => {
    return [...groupRows].sort((a, b) => {
      const aTotal = rate
        ? a.order_total_cny_native + a.order_total_usd * rate
        : a.order_total_cny
      const bTotal = rate
        ? b.order_total_cny_native + b.order_total_usd * rate
        : b.order_total_cny
      return bTotal - aTotal
    })
  }, [groupRows, rate])

  const isItemLevelGroup = activeGroupBy === 'product_group' || activeGroupBy === 'shipping_category'
  const amountLabel = isItemLevelGroup ? '产品金额' : '订单总额'

  const groupTotals = useMemo(() => {
    return sortedRows.reduce(
      (acc, row) => {
        acc.orderCount += Number(row.order_count)
        acc.overdueCount += Number(row.overdue_count)
        acc.cnyTotal += Number(row.order_total_cny_native)
        acc.usdTotal += Number(row.order_total_usd)
        acc.cnyReceived += Number(row.received_cny_native)
        acc.usdReceived += Number(row.received_usd)
        acc.cnyOutstanding += Number(row.outstanding_cny_native)
        acc.usdOutstanding += Number(row.outstanding_usd)
        return acc
      },
      {
        orderCount: 0,
        overdueCount: 0,
        cnyTotal: 0,
        usdTotal: 0,
        cnyReceived: 0,
        usdReceived: 0,
        cnyOutstanding: 0,
        usdOutstanding: 0,
      },
    )
  }, [sortedRows])

  const multiDimensionLabels = selectedDimensions
    .filter((dimension): dimension is BusinessPerformanceDimension => dimension !== null)
    .map((dimension) => DIMENSION_OPTIONS.find((option) => option.value === dimension)?.label ?? dimension)

  const exportScope = dateFrom || dateTo
    ? `${dateFrom || '不限'}至${dateTo || '不限'}`
    : '全部日期'

  async function downloadTableExport(
    payload: {
      fileName: string
      sheetName: string
      columns: string[]
      rows: Array<Array<string | number | null>>
      totalRow?: Array<string | number | null>
    },
    scope: 'group' | 'multi',
  ) {
    if (exporting) return
    setExporting(scope)
    try {
      const response = await fetch('/api/finance/performance/export/xlsx', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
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
      link.download = payload.fileName
      link.click()
      URL.revokeObjectURL(url)
      toast.success('已导出完整表格')
    } catch {
      toast.error('导出失败，请稍后重试')
    } finally {
      setExporting(null)
    }
  }

  function fileNameFor(prefix: string) {
    const groupSuffix = selectedShopGroup ? `_${selectedShopGroup.shop_group_name}` : ''
    return `${prefix.replace(/[\\/:*?"<>|]/g, '_')}${groupSuffix}_${exportScope}.xlsx`
  }

  function exportGroupTable() {
    if (isProductView) {
      exportProductTable()
      return
    }
    const columns = [
      GROUP_COLUMN_LABELS[activeGroupBy],
      '订单数',
      ...(showCnyColumns ? [`${amountLabel}（CNY）`] : []),
      ...(showUsdColumns ? [`${amountLabel}（USD）`] : []),
      ...(showCnyColumns ? ['已收（CNY）'] : []),
      ...(showUsdColumns ? ['已收（USD）'] : []),
      ...(showCnyColumns ? ['未收（CNY）'] : []),
      ...(showUsdColumns ? ['未收（USD）'] : []),
      '逾期订单',
    ]
    const rows = sortedRows.map((row) => {
      const values: Array<string | number> = [row.group_label, Number(row.order_count)]
      if (showCnyColumns) {
        values.push(
          roundWhole(
            rate
              ? Number(row.order_total_cny_native) + Number(row.order_total_usd) * rate
              : Number(row.order_total_cny_native),
          ),
        )
      }
      if (showUsdColumns) values.push(roundWhole(Number(row.order_total_usd)))
      if (showCnyColumns) {
        values.push(
          roundWhole(
            rate
              ? Number(row.received_cny_native) + Number(row.received_usd) * rate
              : Number(row.received_cny_native),
          ),
        )
      }
      if (showUsdColumns) values.push(roundWhole(Number(row.received_usd)))
      if (showCnyColumns) {
        values.push(
          roundWhole(
            rate
              ? Number(row.outstanding_cny_native) + Number(row.outstanding_usd) * rate
              : Number(row.outstanding_cny_native),
          ),
        )
      }
      if (showUsdColumns) values.push(roundWhole(Number(row.outstanding_usd)))
      values.push(Number(row.overdue_count))
      return values
    })
    const totalRow: Array<string | number> = [
      '合计',
      isItemLevelGroup ? '—' : groupTotals.orderCount,
    ]
    if (showCnyColumns) {
      totalRow.push(
        roundWhole(
          rate
            ? groupTotals.cnyTotal + groupTotals.usdTotal * rate
            : groupTotals.cnyTotal,
        ),
      )
    }
    if (showUsdColumns) totalRow.push(roundWhole(groupTotals.usdTotal))
    if (showCnyColumns) {
      totalRow.push(
        roundWhole(
          rate
            ? groupTotals.cnyReceived + groupTotals.usdReceived * rate
            : groupTotals.cnyReceived,
        ),
      )
    }
    if (showUsdColumns) totalRow.push(roundWhole(groupTotals.usdReceived))
    if (showCnyColumns) {
      totalRow.push(
        roundWhole(
          rate
            ? groupTotals.cnyOutstanding + groupTotals.usdOutstanding * rate
            : groupTotals.cnyOutstanding,
        ),
      )
    }
    if (showUsdColumns) totalRow.push(roundWhole(groupTotals.usdOutstanding))
    totalRow.push(isItemLevelGroup ? '—' : groupTotals.overdueCount)
    downloadTableExport(
      {
        fileName: fileNameFor(`业务业绩_${GROUP_COLUMN_LABELS[activeGroupBy]}`),
        sheetName: '业务业绩',
        columns,
        rows,
        totalRow,
      },
      'group',
    )
  }

  function exportProductTable() {
    const hasUnsettledRows = productRows.some(
      (row) => row.unsettled_line_count > 0 || row.missing_exchange_rate_line_count > 0,
    )
    const columns = [
      '产品',
      '销售数量',
      '销售金额（CNY）',
      ...(hasUnsettledRows ? ['销售金额（USD）'] : []),
      '平均客单价（CNY）',
      ...(hasUnsettledRows ? ['平均客单价（USD）'] : []),
      '产品总成本（CNY）',
      '产品总利润（CNY）',
      '结算状态',
    ]
    const rows = productRows.map((row) => {
      const cnySalesAmount = hasUnsettledRows ? row.sales_amount_cny : row.settled_sales_amount_cny
      const cnyAverage = hasUnsettledRows
        ? (row.sales_quantity ? row.sales_amount_cny / row.sales_quantity : 0)
        : (row.settled_quantity ? row.settled_sales_amount_cny / row.settled_quantity : 0)
      const usdAverage = row.sales_quantity ? row.sales_amount_usd / row.sales_quantity : 0
      const settled = row.unsettled_line_count === 0 && row.missing_exchange_rate_line_count === 0
      const values: Array<string | number> = [
        row.product_sku ? `${row.product_name}（${row.product_sku}）` : row.product_name,
        roundWhole(row.sales_quantity),
        roundWhole(cnySalesAmount),
      ]
      if (hasUnsettledRows) values.push(roundWhole(row.sales_amount_usd))
      values.push(roundWhole(cnyAverage))
      if (hasUnsettledRows) values.push(roundWhole(usdAverage))
      values.push(
        row.settled_product_cost_cny === null ? '' : roundWhole(row.settled_product_cost_cny),
        row.settled_product_profit_cny === null ? '' : roundWhole(row.settled_product_profit_cny),
        settled
          ? '已结清'
          : row.missing_exchange_rate_line_count > 0
            ? '待补结清汇率'
            : `含 ${row.unsettled_line_count} 条未结算行`,
      )
      return values
    })
    downloadTableExport(
      {
        fileName: fileNameFor(`业务业绩_${GROUP_COLUMN_LABELS[activeGroupBy]}`),
        sheetName: '业务业绩',
        columns,
        rows,
      },
      'group',
    )
  }

  function exportMultiDimensionTable() {
    const columns = [
      ...multiDimensionLabels,
      '订单数',
      '销售数量',
      '产品销售额（不含运费，CNY）',
      '产品销售额（不含运费，USD）',
    ]
    const rows = filteredMultiDimensionRows.map((row) => {
      const values: Array<string | number | null> = [row.dimension_1_label]
      if (selectedDimensions[1]) values.push(row.dimension_2_label)
      if (selectedDimensions[2]) values.push(row.dimension_3_label)
      values.push(
        Number(row.order_count),
        roundWhole(row.sales_quantity),
        roundWhole(row.sales_amount_cny),
        roundWhole(row.sales_amount_usd),
      )
      return values
    })
    const exportTotals = filteredMultiDimensionRows.reduce(
      (acc, row) => {
        acc.orders += Number(row.order_count)
        acc.qty += Number(row.sales_quantity)
        acc.cny += Number(row.sales_amount_cny)
        acc.usd += Number(row.sales_amount_usd)
        return acc
      },
      { orders: 0, qty: 0, cny: 0, usd: 0 },
    )
    const totalRow: Array<string | number | null> = [
      '合计',
      ...Array(Math.max(0, multiDimensionLabels.length - 1)).fill(''),
      exportTotals.orders,
      roundWhole(exportTotals.qty),
      roundWhole(exportTotals.cny),
      roundWhole(exportTotals.usd),
    ]
    downloadTableExport(
      {
        fileName: fileNameFor(`多维销售总览_${multiDimensionLabels.join('-')}`),
        sheetName: '多维销售总览',
        columns,
        rows,
        totalRow,
      },
      'multi',
    )
  }

  const kpiShowCny = rate ? true : scopeCurrency !== 'USD'
  const kpiShowUsd = !rate && scopeCurrency !== 'CNY'
  const overdueCount = Number(summary.overdue_count)
  const overdueInline = (
    <span
      className={
        overdueCount > 0 ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'
      }
    >
      / {overdueCount} 单逾期
    </span>
  )

  return (
    <div className={cn('space-y-4', pending && 'opacity-70')}>
      <section className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
        <span className="whitespace-nowrap text-xs font-semibold text-muted-foreground">
          店铺分组视图
        </span>
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="店铺分组">
          <button
            type="button"
            role="tab"
            aria-selected={activeShopGroupId === ''}
            onClick={() => applyShopGroup('')}
            className={cn(
              'inline-flex h-[34px] items-center gap-1.5 rounded-lg border px-3 text-[12.5px] font-medium transition-colors',
              activeShopGroupId === ''
                ? 'border-primary bg-primary text-primary-foreground shadow-sm'
                : 'border-slate-200 bg-background text-slate-600 hover:border-slate-300 hover:bg-slate-50',
            )}
          >
            <span
              className={cn(
                'h-[7px] w-[7px] shrink-0 rounded-full',
                activeShopGroupId === '' ? 'bg-white' : 'bg-slate-300',
              )}
            />
            全部部门
          </button>
          {shopGroups.map((group) => {
            const active = activeShopGroupId === group.shop_group_id
            const ccy = normalizeCurrency(group.currency)
            return (
              <button
                key={group.shop_group_id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => applyShopGroup(group.shop_group_id)}
                className={cn(
                  'inline-flex h-[34px] items-center gap-1.5 rounded-lg border px-3 text-[12.5px] font-medium transition-colors',
                  active
                    ? 'border-primary bg-primary text-primary-foreground shadow-sm'
                    : 'border-slate-200 bg-background text-slate-600 hover:border-slate-300 hover:bg-slate-50',
                )}
              >
                <span
                  className={cn(
                    'h-[7px] w-[7px] shrink-0 rounded-full',
                    active ? 'bg-white' : ccy === 'USD' ? 'bg-blue-400' : 'bg-orange-400',
                  )}
                />
                {group.shop_group_name} · {currencyLabel(group.currency)}
              </button>
            )
          })}
        </div>
        <span className="ml-auto text-right text-[11.5px] text-muted-foreground">
          当前范围：{scopeLabel} · {yearKey}年全年
        </span>
      </section>

      <ShopGroupYearCharts
        shopGroups={shopGroups}
        selectedShopGroupId={activeShopGroupId || undefined}
        rows={monthlyOverviewRows}
        yearKey={yearKey}
      />

      <div className="flex items-center gap-3 rounded-xl border bg-card p-4 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
        <label className="text-sm font-medium text-muted-foreground">
          USD→CNY 汇率
        </label>
        <Input
          type="number"
          step="0.0001"
          min="0"
          placeholder="填写后美金按此汇率折算为人民币"
          value={exchangeRate}
          onChange={(event) => setExchangeRate(event.target.value)}
          className="w-[240px] border-amber-300 bg-amber-50 font-semibold text-amber-950 focus-visible:ring-amber-400"
        />
        {rate && (
          <span className="text-sm text-muted-foreground">当前汇率：{rate}</span>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              订单数（按下单日期）
              <span className="rounded-full bg-primary/10 px-1.5 text-[10px] font-semibold text-primary">
                {scopeCurrency ? '按部门' : '全部'}
              </span>
            </div>
            <div className="mt-1 text-xl font-semibold tabular-nums">
              {Number(summary.order_count)}
            </div>
            <div className="mt-1.5 text-[11px] text-muted-foreground">当前店铺分组范围</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-muted-foreground">订单总额</div>
            {rate ? (
              <div className="mt-1 text-xl font-semibold tabular-nums">
                {formatCny(Number(consolidatedOrderTotal))}
              </div>
            ) : (
              <div className="mt-1 space-y-1">
                {kpiShowCny && (
                  <div className="flex items-baseline gap-1.5 whitespace-nowrap">
                    {!scopeCurrency && (
                      <span className="w-[34px] shrink-0 text-[10.5px] font-medium text-muted-foreground">
                        人民币
                      </span>
                    )}
                    <span className="text-xl font-semibold tabular-nums">
                      {formatCny(Number(summary.order_total_cny_native))}
                    </span>
                  </div>
                )}
                {kpiShowUsd && (
                  <div className="flex items-baseline gap-1.5 whitespace-nowrap">
                    {!scopeCurrency && (
                      <span className="w-[34px] shrink-0 text-[10.5px] font-medium text-muted-foreground">
                        美元
                      </span>
                    )}
                    <span className="text-xl font-semibold tabular-nums">
                      {formatUsd(Number(summary.order_total_usd))}
                    </span>
                  </div>
                )}
              </div>
            )}
            <div className="mt-1.5 text-[11px] text-muted-foreground">按下单日期汇总 · 含全部状态</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-muted-foreground">已收</div>
            {rate ? (
              <>
                <div className="mt-1 text-xl font-semibold tabular-nums text-green-700">
                  {formatCny(Number(consolidatedReceived))}
                </div>
                <KpiProgressRow
                  label="收现率"
                  received={Number(consolidatedReceived)}
                  total={Number(consolidatedOrderTotal)}
                />
              </>
            ) : (
              <div className="mt-1 space-y-1">
                {kpiShowCny && (
                  <div>
                    <div className="flex items-baseline gap-1.5 whitespace-nowrap">
                      {!scopeCurrency && (
                        <span className="w-[34px] shrink-0 text-[10.5px] font-medium text-muted-foreground">
                          人民币
                        </span>
                      )}
                      <span className="text-xl font-semibold tabular-nums text-green-700">
                        {formatCny(Number(summary.received_cny_native))}
                      </span>
                    </div>
                    <KpiProgressRow
                      label={scopeCurrency ? '收现率' : '人民币'}
                      received={Number(summary.received_cny_native)}
                      total={Number(summary.order_total_cny_native)}
                    />
                  </div>
                )}
                {kpiShowUsd && (
                  <div>
                    <div className="flex items-baseline gap-1.5 whitespace-nowrap">
                      {!scopeCurrency && (
                        <span className="w-[34px] shrink-0 text-[10.5px] font-medium text-muted-foreground">
                          美元
                        </span>
                      )}
                      <span className="text-xl font-semibold tabular-nums text-green-700">
                        {formatUsd(Number(summary.received_usd))}
                      </span>
                    </div>
                    <KpiProgressRow
                      label={scopeCurrency ? '收现率' : '美元'}
                      received={Number(summary.received_usd)}
                      total={Number(summary.order_total_usd)}
                      usd
                    />
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>
        <Card className={overdueCount > 0 ? 'border-destructive/40' : undefined}>
          <CardContent className="p-4">
            <div className="text-xs text-muted-foreground">未收 / 逾期订单</div>
            {rate ? (
              <div className="mt-1 text-xl font-semibold tabular-nums">
                {formatCny(Number(consolidatedOutstanding))}{' '}
                <span
                  className={
                    overdueCount > 0 ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'
                  }
                >
                  / {overdueCount} 单
                </span>
              </div>
            ) : (
              <div className="mt-1 space-y-1">
                {kpiShowCny && (
                  <div className="flex flex-wrap items-baseline gap-1.5 whitespace-nowrap">
                    {!scopeCurrency && (
                      <span className="w-[34px] shrink-0 text-[10.5px] font-medium text-muted-foreground">
                        人民币
                      </span>
                    )}
                    <span className="text-xl font-semibold tabular-nums">
                      {formatCny(Number(summary.outstanding_cny_native))}
                    </span>
                    {scopeCurrency === 'CNY' && overdueInline}
                  </div>
                )}
                {kpiShowUsd && (
                  <div className="flex flex-wrap items-baseline gap-1.5 whitespace-nowrap">
                    {!scopeCurrency && (
                      <span className="w-[34px] shrink-0 text-[10.5px] font-medium text-muted-foreground">
                        美元
                      </span>
                    )}
                    <span className="text-xl font-semibold tabular-nums">
                      {formatUsd(Number(summary.outstanding_usd))}
                    </span>
                    {scopeCurrency === 'USD' && overdueInline}
                  </div>
                )}
              </div>
            )}
            <div className="mt-1.5 text-[11px] text-muted-foreground">
              {scopeCurrency ? '按下单日期统计未收金额' : `未收 / 逾期订单：${overdueCount} 单逾期`}
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6">
          <div className="space-y-1.5 sm:col-span-2">
            <label className="text-xs font-medium text-muted-foreground">下单日期</label>
            <DateRangePicker key={`order-${orderPickerVersion}`} from={dateFrom} to={dateTo} onChange={({ from, to }) => {
              setDateFrom(from)
              setDateTo(to)
              setOrderRangeTouched(true)
              if (from && !receivedRangeTouched && (receivedFrom || receivedTo)) {
                setReceivedFrom('')
                setReceivedTo('')
                setReceivedPickerVersion((value) => value + 1)
              }
            }} className="w-full" />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <label className="text-xs font-medium text-muted-foreground">
              收款日期
              <span className="ml-1 font-normal">（按实际到账日筛选订单）</span>
            </label>
            <DateRangePicker key={`received-${receivedPickerVersion}`} from={receivedFrom} to={receivedTo} onChange={({ from, to }) => {
              setReceivedFrom(from)
              setReceivedTo(to)
              setReceivedRangeTouched(true)
              if (from && !orderRangeTouched && (dateFrom || dateTo)) {
                setDateFrom('')
                setDateTo('')
                setOrderPickerVersion((value) => value + 1)
              }
            }} className="w-full" />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">店铺分组</label>
            <Select
              value={activeShopGroupId || 'all'}
              onValueChange={(value) => applyShopGroup(value === 'all' ? '' : value)}
            >
              <SelectTrigger aria-label="店铺分组">
                <SelectValue placeholder="全部部门" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部部门</SelectItem>
                {shopGroups.map((group) => (
                  <SelectItem key={group.shop_group_id} value={group.shop_group_id}>
                    {group.shop_group_name} · {currencyLabel(group.currency)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">业务</label>
            <MultiSelect
              options={salespeople}
              value={selectedSalespeople}
              onChange={setSelectedSalespeople}
              placeholder="全部业务"
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">渠道</label>
            <MultiSelect
              options={shops}
              value={selectedShops}
              onChange={setSelectedShops}
              placeholder="全部渠道"
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">产品品类</label>
            <MultiSelect
              options={productGroups}
              value={selectedProductGroups}
              onChange={setSelectedProductGroups}
              placeholder="全部品类"
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">发货分类</label>
            <MultiSelect
              options={SHIPPING_OPTIONS}
              value={selectedShipping}
              onChange={(value) =>
                setSelectedShipping(value as DailyOrderShippingCategory[])
              }
              placeholder="全部分类"
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => navigate(buildUrl())}>筛选</Button>
          <Button variant="outline" onClick={clearFilters}>
            清空
          </Button>
          <span className="inline-flex items-center rounded-full bg-primary/10 px-2.5 py-1 text-[11px] font-medium text-primary">
            已按「{scopeLabel}」过滤全部图表、指标、明细与导出
          </span>
        </div>
        <p className="text-xs text-muted-foreground">
          下单日期与收款日期按订单取交集：只选一个时按该条件筛选订单；两个都选时，只保留「下单日期内下单」且「收款日期内有到账（含建单录入实收）」的订单。「已收」金额按实际到账日归集。切换店铺分组会保留当前其他筛选条件。
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {GROUP_TABS.filter((tab) => canViewProfit || !['catalog_product', 'custom_product'].includes(tab.value)).map((tab) => (
          <Button
            key={tab.value}
            variant={activeGroupBy === tab.value ? 'default' : 'outline'}
            size="sm"
            onClick={() => switchGroupBy(tab.value)}
          >
            {tab.label}
          </Button>
        ))}
        <Button
          variant="outline"
          size="sm"
          className="ml-auto"
          onClick={exportGroupTable}
          disabled={exporting !== null || (isProductView ? productRows.length === 0 : sortedRows.length === 0)}
        >
          <Download className="h-3.5 w-3.5" />
          {exporting === 'group' ? '导出中…' : '导出表格'}
        </Button>
      </div>

      {isProductView ? (
        <ProductPerformanceTable rows={productRows} />
      ) : (
      <>
      <div className="overflow-x-auto rounded-md border">
        <Table className="min-w-[900px]">
          <TableHeader>
            <TableRow>
              <TableHead>{GROUP_COLUMN_LABELS[activeGroupBy]}</TableHead>
              <TableHead className="text-right">订单数</TableHead>
              {rate ? (
                <>
                  <TableHead className="text-right">{amountLabel}（CNY）</TableHead>
                  <TableHead className="text-right">已收（CNY）</TableHead>
                  <TableHead className="text-right">未收（CNY）</TableHead>
                </>
              ) : (
                <>
                  {showCnyColumns && (
                    <TableHead className="text-right">{amountLabel}（CNY）</TableHead>
                  )}
                  {showUsdColumns && (
                    <TableHead className="text-right">{amountLabel}（USD）</TableHead>
                  )}
                  {showCnyColumns && (
                    <TableHead className="text-right">已收（CNY）</TableHead>
                  )}
                  {showUsdColumns && (
                    <TableHead className="text-right">已收（USD）</TableHead>
                  )}
                  {showCnyColumns && (
                    <TableHead className="text-right">未收（CNY）</TableHead>
                  )}
                  {showUsdColumns && (
                    <TableHead className="text-right">未收（USD）</TableHead>
                  )}
                </>
              )}
              <TableHead className="text-right">逾期订单</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sortedRows.map((row) => {
              const rowOrderTotal = rate
                ? row.order_total_cny_native + row.order_total_usd * rate
                : null
              const rowReceived = rate
                ? row.received_cny_native + row.received_usd * rate
                : null
              const rowOutstanding = rate
                ? row.outstanding_cny_native + row.outstanding_usd * rate
                : null
              return (
                <TableRow key={row.group_key}>
                  <TableCell className="font-medium">{row.group_label}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {Number(row.order_count)}
                  </TableCell>
                  {rate ? (
                    <>
                      <TableCell className="text-right tabular-nums">
                        {formatCnyWhole(Number(rowOrderTotal))}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-green-700">
                        {formatCnyWhole(Number(rowReceived))}
                      </TableCell>
                      <TableCell
                        className={cn(
                          'text-right tabular-nums',
                          roundWhole(Number(rowOutstanding)) !== 0 && 'text-destructive',
                        )}
                      >
                        {formatCnyWhole(Number(rowOutstanding))}
                      </TableCell>
                    </>
                  ) : (
                    <>
                      {showCnyColumns && (
                        <TableCell className="text-right tabular-nums">
                          {formatCnyWhole(Number(row.order_total_cny_native))}
                        </TableCell>
                      )}
                      {showUsdColumns && (
                        <TableCell className="text-right tabular-nums">
                          {formatUsdWhole(Number(row.order_total_usd))}
                        </TableCell>
                      )}
                      {showCnyColumns && (
                        <TableCell className="text-right tabular-nums text-green-700">
                          {formatCnyWhole(Number(row.received_cny_native))}
                        </TableCell>
                      )}
                      {showUsdColumns && (
                        <TableCell className="text-right tabular-nums text-green-700">
                          {formatUsdWhole(Number(row.received_usd))}
                        </TableCell>
                      )}
                      {showCnyColumns && (
                        <TableCell
                          className={cn(
                            'text-right tabular-nums',
                            roundWhole(Number(row.outstanding_cny)) !== 0 && 'text-destructive',
                          )}
                        >
                          {formatCnyWhole(Number(row.outstanding_cny_native))}
                        </TableCell>
                      )}
                      {showUsdColumns && (
                        <TableCell
                          className={cn(
                            'text-right tabular-nums',
                            roundWhole(Number(row.outstanding_usd)) !== 0 && 'text-destructive',
                          )}
                        >
                          {formatUsdWhole(Number(row.outstanding_usd))}
                        </TableCell>
                      )}
                    </>
                  )}
                  <TableCell className="text-right tabular-nums">
                    {Number(row.overdue_count) > 0 ? (
                      <span className="text-destructive">{Number(row.overdue_count)}</span>
                    ) : (
                      Number(row.overdue_count)
                    )}
                  </TableCell>
                </TableRow>
              )
            })}
            {sortedRows.length > 0 && (
              <TableRow className="border-t-2 bg-muted/40 font-semibold">
                <TableCell>合计</TableCell>
                <TableCell
                  className="text-right tabular-nums"
                  title={isItemLevelGroup ? '跨分组订单会计入多个分类，故不合计订单数' : undefined}
                >
                  {isItemLevelGroup ? '—' : groupTotals.orderCount}
                </TableCell>
                {rate ? (
                  <>
                    <TableCell className="text-right tabular-nums">
                      {formatCnyWhole(groupTotals.cnyTotal + groupTotals.usdTotal * rate)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-green-700">
                      {formatCnyWhole(groupTotals.cnyReceived + groupTotals.usdReceived * rate)}
                    </TableCell>
                    <TableCell
                      className={cn(
                        'text-right tabular-nums',
                        roundWhole(groupTotals.cnyOutstanding + groupTotals.usdOutstanding * rate) !== 0 &&
                          'text-destructive',
                      )}
                    >
                      {formatCnyWhole(groupTotals.cnyOutstanding + groupTotals.usdOutstanding * rate)}
                    </TableCell>
                  </>
                ) : (
                  <>
                    {showCnyColumns && (
                      <TableCell className="text-right tabular-nums">
                        {formatCnyWhole(groupTotals.cnyTotal)}
                      </TableCell>
                    )}
                    {showUsdColumns && (
                      <TableCell className="text-right tabular-nums">
                        {formatUsdWhole(groupTotals.usdTotal)}
                      </TableCell>
                    )}
                    {showCnyColumns && (
                      <TableCell className="text-right tabular-nums text-green-700">
                        {formatCnyWhole(groupTotals.cnyReceived)}
                      </TableCell>
                    )}
                    {showUsdColumns && (
                      <TableCell className="text-right tabular-nums text-green-700">
                        {formatUsdWhole(groupTotals.usdReceived)}
                      </TableCell>
                    )}
                    {showCnyColumns && (
                      <TableCell
                        className={cn(
                          'text-right tabular-nums',
                          roundWhole(groupTotals.cnyOutstanding) !== 0 && 'text-destructive',
                        )}
                      >
                        {formatCnyWhole(groupTotals.cnyOutstanding)}
                      </TableCell>
                    )}
                    {showUsdColumns && (
                      <TableCell
                        className={cn(
                          'text-right tabular-nums',
                          roundWhole(groupTotals.usdOutstanding) !== 0 && 'text-destructive',
                        )}
                      >
                        {formatUsdWhole(groupTotals.usdOutstanding)}
                      </TableCell>
                    )}
                  </>
                )}
                <TableCell className="text-right tabular-nums">
                  {isItemLevelGroup ? '—' : groupTotals.overdueCount}
                </TableCell>
              </TableRow>
            )}
            {sortedRows.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={rate ? 6 : 3 + (showCnyColumns ? 3 : 0) + (showUsdColumns ? 3 : 0)}
                  className="py-12 text-center text-muted-foreground"
                >
                  暂无符合条件的数据
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
      {isItemLevelGroup && (
        <p className="text-xs text-muted-foreground">
          {activeGroupBy === 'shipping_category'
            ? '本表按产品明细行汇总：产品金额不含整单运费应收，也不含未填发货分类的产品行，因此合计小于上方「订单总额」。'
            : '本表按产品明细行汇总：产品金额不含整单运费应收，因此合计小于上方「订单总额」。'}
        </p>
      )}
      {(activeGroupBy === 'date' || activeGroupBy === 'month') && (
        <p className="text-xs text-muted-foreground">
          本表订单数、订单总额与未收按下单日期归行；「已收」按实际到账日归行，因此可能出现订单数为 0、只有已收的行（早期订单在本期到账）。
        </p>
      )}
      </>
      )}

      <div className="space-y-3 rounded-xl border bg-card p-4 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-semibold">多维销售总览</h2>
              {multiPending && <span className="text-[13px] font-normal text-muted-foreground">更新中…</span>}
            </div>
            <p className="text-base text-muted-foreground">第一层维度分组、第二层维度做明细行、第三层维度做列，分组可折叠并带汇总行；金额按页面汇率折合，未填汇率时分别显示 CNY 与 USD；沿用上方筛选条件。</p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="h-9 text-sm"
            onClick={exportMultiDimensionTable}
            disabled={exporting !== null || multiPending || filteredMultiDimensionRows.length === 0}
          >
            <Download className="h-3.5 w-3.5" />
            {exporting === 'multi' ? '导出中…' : '导出表格'}
          </Button>
        </div>
        <div className="grid gap-3 md:grid-cols-3">
          {(['第一层维度（行）', '第二层维度（子行）', '第三层维度（列）'] as const).map((label, index) => (
            <div key={label} className="space-y-1.5">
              <label className="text-[13px] font-medium text-muted-foreground">{label}</label>
              <Select
                value={selectedDimensions[index] ?? 'none'}
                disabled={index === 2 && !selectedDimensions[1]}
                onValueChange={(value) => updateDimension(
                  index as 0 | 1 | 2,
                  value === 'none' ? null : value as BusinessPerformanceDimension,
                )}
              >
                <SelectTrigger className="h-10 text-sm"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {index > 0 && <SelectItem value="none">不分层</SelectItem>}
                  {DIMENSION_OPTIONS.map((option) => (
                    <SelectItem
                      key={option.value}
                      value={option.value}
                      disabled={selectedDimensions.some((dimension, position) => position !== index && dimension === option.value)}
                    >
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {selectedDimensions.map((dimension, index) => {
              if (!dimension) return null
              const label = DIMENSION_OPTIONS.find((option) => option.value === dimension)?.label ?? dimension
              return (
                <MultiSelect
                  key={`${index}-${dimension}`}
                  options={multiDimensionOptions[index]}
                  value={selectedDimensionValues[index]}
                  onChange={(value) => {
                    setSelectedDimensionValues((current) => {
                      const next = [...current] as [string[], string[], string[]]
                      next[index] = value
                      return next
                    })
                  }}
                  placeholder={`全部${label}`}
                  className="h-9 w-48 bg-background px-2.5 text-sm"
                />
              )
            })}
          </div>
          {(selectedDimensions[1] || selectedDimensions[2]) && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] text-muted-foreground">{multiDimensionLabels.join(' × ')}</span>
              {selectedDimensions[2] && (
                <div className="inline-flex overflow-hidden rounded-md border">
                  {(['amount', 'orders', 'qty'] as const).map((metric) => (
                    <Button
                      key={metric}
                      type="button"
                      size="sm"
                      variant={multiMetric === metric ? 'default' : 'ghost'}
                      className="h-9 rounded-none px-3 text-[13px]"
                      onClick={() => setMultiMetric(metric)}
                    >
                      {MULTI_METRIC_LABELS[metric]}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        <div
          className={cn(
            'overflow-hidden rounded-md border transition-opacity',
            multiPending && 'pointer-events-none opacity-60',
          )}
          aria-busy={multiPending}
        >
          {multiTree.hasColumns ? (
            <Table className="min-w-[900px]" containerClassName="max-h-[560px]">
              <TableHeader className="[&_tr]:border-b-2 [&_tr]:border-slate-300">
                <TableRow className="hover:bg-transparent">
                  <TableHead className="sticky left-0 top-0 z-30 min-w-40 bg-[#eef2f8] text-[15px] font-bold tracking-[0.02em] text-slate-600">
                    <span className="text-[15px] text-slate-900">{multiDimensionLabels[0]}</span>
                    {multiTree.hasRows && (
                      <span className="ml-1 font-semibold text-slate-500">/ {multiDimensionLabels[1]}</span>
                    )}
                  </TableHead>
                  {multiTree.columns.map((column) => (
                    <TableHead
                      key={column.key}
                      className="sticky top-0 z-20 whitespace-nowrap bg-[#eef2f8] text-right text-[15px] font-bold tracking-[0.02em] text-slate-600"
                    >
                      {column.label}
                    </TableHead>
                  ))}
                  <TableHead className="sticky top-0 z-20 bg-[#eef2f8] text-right text-[15px] font-bold tracking-[0.02em] text-slate-600">
                    合计
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {multiTree.groups.map((group) => {
                  const collapsed = collapsedMultiGroups.has(group.key)
                  return (
                    <Fragment key={group.key}>
                      {multiTree.hasRows && (
                        <TableRow
                          className="group cursor-pointer border-y border-[#c9dcf7] bg-[#e6effc] outline-none transition-colors hover:bg-[#dbe8fa] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                          title={collapsed ? '展开' : '折叠'}
                          tabIndex={0}
                          aria-expanded={!collapsed}
                          onClick={() => toggleMultiGroup(group.key)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault()
                              toggleMultiGroup(group.key)
                            }
                          }}
                        >
                          <TableCell className="sticky left-0 z-10 h-11 bg-[#e6effc] py-0 pl-3 pr-3 shadow-[inset_3px_0_0_#2563eb] transition-colors group-hover:bg-[#dbe8fa]">
                            <span className="inline-flex items-center">
                              <span className="mr-1.5 inline-flex h-[19px] w-[19px] shrink-0 items-center justify-center rounded-md border border-[#bfd2ee] bg-white text-[#1d4ed8]">
                                {collapsed ? (
                                  <ChevronRight className="h-3 w-3" />
                                ) : (
                                  <ChevronDown className="h-3 w-3" />
                                )}
                              </span>
                              <span className="text-[16px] font-extrabold tracking-[-0.01em] text-[#0f2a5f]">
                                {group.label}
                              </span>
                              <span className="ml-1.5 inline-flex h-[19px] items-center rounded-full border border-[#bcd0ee] bg-white px-1.5 text-[12px] font-bold text-[#365f96]">
                                {wholeNumberFormat.format(group.agg.orders)} 单
                              </span>
                            </span>
                          </TableCell>
                          <TableCell
                            colSpan={multiTree.columns.length + 1}
                            className="bg-[#e6effc] transition-colors group-hover:bg-[#dbe8fa]"
                          />
                        </TableRow>
                      )}
                      {(!multiTree.hasRows || !collapsed) &&
                        group.rows.map((row) => (
                          <TableRow key={row.key} className="group">
                            <TableCell
                              className={cn(
                                'sticky left-0 z-10 bg-background font-normal transition-colors group-hover:bg-slate-50',
                                multiTree.hasRows &&
                                  "relative pl-[38px] before:absolute before:bottom-0 before:left-[20px] before:top-0 before:w-px before:bg-[#dbe4f0] before:content-[''] after:absolute after:left-[20px] after:top-1/2 after:h-px after:w-[9px] after:bg-[#dbe4f0] after:content-['']",
                              )}
                            >
                              <div className="truncate text-[15px] text-slate-700">{row.label}</div>
                            </TableCell>
                            {multiTree.columns.map((column) => (
                              <TableCell
                                key={column.key}
                                className="text-right align-middle text-[15px] text-slate-700 transition-colors group-hover:bg-slate-50"
                              >
                                <MultiMetricValue
                                  cell={row.cells.get(column.key) ?? EMPTY_MULTI_AGG}
                                  metric={multiMetric}
                                  rate={rate}
                                />
                              </TableCell>
                            ))}
                            <TableCell className="text-right align-middle text-[15px] font-medium text-slate-800 transition-colors group-hover:bg-slate-50">
                              <MultiMetricValue cell={row.agg} metric={multiMetric} rate={rate} />
                            </TableCell>
                          </TableRow>
                        ))}
                      {multiTree.hasRows && (
                        <TableRow className="group border-y border-[#dbe4f0] bg-[#f1f5fb] hover:bg-[#eaf0f8]">
                          <TableCell className="sticky left-0 z-10 bg-[#f1f5fb] pl-[38px] text-[13px] font-semibold text-slate-600 transition-colors group-hover:bg-[#eaf0f8]">
                            <span className="inline-flex items-center gap-1.5">
                              {group.label}
                              <span className="inline-flex h-[17px] items-center rounded bg-[#dfe8f5] px-1.5 text-[11px] font-bold text-[#46628a]">
                                汇总
                              </span>
                            </span>
                          </TableCell>
                          {multiTree.columns.map((column) => (
                            <TableCell
                              key={column.key}
                              className="text-right align-middle text-[14px] font-semibold text-slate-800 transition-colors group-hover:bg-[#eaf0f8]"
                            >
                              <MultiMetricValue
                                cell={group.cells.get(column.key) ?? EMPTY_MULTI_AGG}
                                metric={multiMetric}
                                rate={rate}
                              />
                            </TableCell>
                          ))}
                          <TableCell className="text-right align-middle text-[14px] font-bold text-slate-900 transition-colors group-hover:bg-[#eaf0f8]">
                            <MultiMetricValue cell={group.agg} metric={multiMetric} rate={rate} />
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  )
                })}
                {multiTree.groups.length === 0 && (
                  <TableRow>
                    <TableCell
                      colSpan={multiTree.columns.length + 2}
                      className="py-12 text-center text-muted-foreground"
                    >
                      暂无符合筛选条件的数据
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
              <TableFooter className="border-0 bg-[#1e3a5f] font-medium">
                <TableRow className="border-0 bg-[#1e3a5f] hover:bg-[#1e3a5f]">
                  <TableCell className="sticky bottom-0 left-0 z-20 h-10 bg-[#1e3a5f] text-[15px] font-bold tracking-[0.04em] text-white">
                    总计
                  </TableCell>
                  {multiTree.columns.map((column) => (
                    <TableCell
                      key={column.key}
                      className="sticky bottom-0 z-10 bg-[#1e3a5f] text-right text-[15px] font-bold text-white"
                    >
                      <MultiMetricValue cell={column.agg} metric={multiMetric} rate={rate} inverted />
                    </TableCell>
                  ))}
                  <TableCell className="sticky bottom-0 z-10 bg-[#1e3a5f] text-right text-[15px] font-bold text-white">
                    <MultiMetricValue cell={multiTree.grand} metric={multiMetric} rate={rate} inverted />
                  </TableCell>
                </TableRow>
              </TableFooter>
            </Table>
          ) : (
            <Table className="min-w-[760px]" containerClassName="max-h-[560px]">
              <TableHeader className="[&_tr]:border-b-2 [&_tr]:border-slate-300">
                <TableRow className="hover:bg-transparent">
                  <TableHead className="sticky left-0 top-0 z-30 min-w-40 bg-[#eef2f8] text-[15px] font-bold tracking-[0.02em] text-slate-600">
                    <span className="text-[15px] text-slate-900">{multiDimensionLabels[0]}</span>
                    {multiTree.hasRows && (
                      <span className="ml-1 font-semibold text-slate-500">/ {multiDimensionLabels[1]}</span>
                    )}
                  </TableHead>
                  <TableHead className="sticky top-0 z-20 bg-[#eef2f8] text-right text-[15px] font-bold tracking-[0.02em] text-slate-600">
                    销售额{rate ? '（折合 CNY）' : '（CNY / USD）'}
                  </TableHead>
                  <TableHead className="sticky top-0 z-20 bg-[#eef2f8] text-right text-[15px] font-bold tracking-[0.02em] text-slate-600">
                    订单数
                  </TableHead>
                  <TableHead className="sticky top-0 z-20 bg-[#eef2f8] text-right text-[15px] font-bold tracking-[0.02em] text-slate-600">
                    销售数量
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {multiTree.groups.map((group) => {
                  const collapsed = collapsedMultiGroups.has(group.key)
                  return (
                    <Fragment key={group.key}>
                      {multiTree.hasRows && (
                        <TableRow
                          className="group cursor-pointer border-y border-[#c9dcf7] bg-[#e6effc] outline-none transition-colors hover:bg-[#dbe8fa] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                          title={collapsed ? '展开' : '折叠'}
                          tabIndex={0}
                          aria-expanded={!collapsed}
                          onClick={() => toggleMultiGroup(group.key)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault()
                              toggleMultiGroup(group.key)
                            }
                          }}
                        >
                          <TableCell className="sticky left-0 z-10 h-11 bg-[#e6effc] py-0 pl-3 pr-3 shadow-[inset_3px_0_0_#2563eb] transition-colors group-hover:bg-[#dbe8fa]">
                            <span className="inline-flex items-center">
                              <span className="mr-1.5 inline-flex h-[19px] w-[19px] shrink-0 items-center justify-center rounded-md border border-[#bfd2ee] bg-white text-[#1d4ed8]">
                                {collapsed ? (
                                  <ChevronRight className="h-3 w-3" />
                                ) : (
                                  <ChevronDown className="h-3 w-3" />
                                )}
                              </span>
                              <span className="text-[16px] font-extrabold tracking-[-0.01em] text-[#0f2a5f]">
                                {group.label}
                              </span>
                              <span className="ml-1.5 inline-flex h-[19px] items-center rounded-full border border-[#bcd0ee] bg-white px-1.5 text-[12px] font-bold text-[#365f96]">
                                {wholeNumberFormat.format(group.agg.orders)} 单
                              </span>
                            </span>
                          </TableCell>
                          <TableCell
                            colSpan={3}
                            className="bg-[#e6effc] transition-colors group-hover:bg-[#dbe8fa]"
                          />
                        </TableRow>
                      )}
                      {(!multiTree.hasRows || !collapsed) &&
                        group.rows.map((row) => (
                          <TableRow key={row.key} className="group">
                            <TableCell
                              className={cn(
                                'sticky left-0 z-10 bg-background font-normal transition-colors group-hover:bg-slate-50',
                                multiTree.hasRows &&
                                  "relative pl-[38px] before:absolute before:bottom-0 before:left-[20px] before:top-0 before:w-px before:bg-[#dbe4f0] before:content-[''] after:absolute after:left-[20px] after:top-1/2 after:h-px after:w-[9px] after:bg-[#dbe4f0] after:content-['']",
                              )}
                            >
                              <div className="truncate text-[15px] text-slate-700">{row.label}</div>
                            </TableCell>
                            <TableCell className="text-right align-middle text-[15px] text-slate-700 transition-colors group-hover:bg-slate-50">
                              <MultiMetricValue cell={row.agg} metric="amount" rate={rate} />
                            </TableCell>
                            <TableCell className="text-right align-middle text-[15px] tabular-nums text-slate-700 transition-colors group-hover:bg-slate-50">
                              {row.agg.orders > 0 ? wholeNumberFormat.format(row.agg.orders) : '—'}
                            </TableCell>
                            <TableCell className="text-right align-middle text-[15px] tabular-nums text-slate-700 transition-colors group-hover:bg-slate-50">
                              {row.agg.qty > 0 ? formatQuantityWhole(row.agg.qty) : '—'}
                            </TableCell>
                          </TableRow>
                        ))}
                      {multiTree.hasRows && (
                        <TableRow className="group border-y border-[#dbe4f0] bg-[#f1f5fb] font-medium hover:bg-[#eaf0f8]">
                          <TableCell className="sticky left-0 z-10 bg-[#f1f5fb] pl-[38px] text-[13px] font-semibold text-slate-600 transition-colors group-hover:bg-[#eaf0f8]">
                            <span className="inline-flex items-center gap-1.5">
                              {group.label}
                              <span className="inline-flex h-[17px] items-center rounded bg-[#dfe8f5] px-1.5 text-[11px] font-bold text-[#46628a]">
                                汇总
                              </span>
                            </span>
                          </TableCell>
                          <TableCell className="text-right align-middle text-[14px] font-semibold text-slate-800 transition-colors group-hover:bg-[#eaf0f8]">
                            <MultiMetricValue cell={group.agg} metric="amount" rate={rate} />
                          </TableCell>
                          <TableCell className="text-right align-middle text-[14px] font-semibold tabular-nums text-slate-800 transition-colors group-hover:bg-[#eaf0f8]">
                            {wholeNumberFormat.format(group.agg.orders)}
                          </TableCell>
                          <TableCell className="text-right align-middle text-[14px] font-semibold tabular-nums text-slate-800 transition-colors group-hover:bg-[#eaf0f8]">
                            {formatQuantityWhole(group.agg.qty)}
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  )
                })}
                {multiTree.groups.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={4} className="py-12 text-center text-muted-foreground">
                      暂无符合筛选条件的数据
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
              <TableFooter className="border-0 bg-[#1e3a5f] font-medium">
                <TableRow className="border-0 bg-[#1e3a5f] hover:bg-[#1e3a5f]">
                  <TableCell className="sticky bottom-0 left-0 z-20 h-10 bg-[#1e3a5f] text-[15px] font-bold tracking-[0.04em] text-white">
                    总计
                  </TableCell>
                  <TableCell className="sticky bottom-0 z-10 bg-[#1e3a5f] text-right text-[15px] font-bold text-white">
                    <MultiMetricValue cell={multiTree.grand} metric="amount" rate={rate} inverted />
                  </TableCell>
                  <TableCell className="sticky bottom-0 z-10 bg-[#1e3a5f] text-right text-[15px] font-bold tabular-nums text-white">
                    {wholeNumberFormat.format(multiTree.grand.orders)}
                  </TableCell>
                  <TableCell className="sticky bottom-0 z-10 bg-[#1e3a5f] text-right text-[15px] font-bold tabular-nums text-white">
                    {formatQuantityWhole(multiTree.grand.qty)}
                  </TableCell>
                </TableRow>
              </TableFooter>
            </Table>
          )}
        </div>
      </div>

      <CustomerCohortDashboard
        rows={customerCohortRows}
        newCustomerRows={newCustomerFirstYearRows}
        newCustomerWindow={newCustomerWindow}
        newCustomerWindowExplicit={newCustomerWindowExplicit}
      />
    </div>
  )
}
