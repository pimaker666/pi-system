'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { AlertTriangle, ArrowDown, ArrowUp, ArrowUpDown, Download } from 'lucide-react'
import { cn } from '@/lib/utils'

import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { MultiSelectFilter } from '@/components/shared/multi-select-filter'
import type { BusinessOrderProfitRow } from '@/lib/actions/business-order-profit'
import {
  maskCountText,
  maskMoneyText,
  maskPercentText,
  useProfitHidden,
} from '@/components/finance/profit-privacy'
import {
  filterProfitRowsByColumns,
  productProfitRatePercent,
  profitRatePercent,
  sortProfitRows,
  type ProfitSortDirection,
  type ProfitSortKey,
} from '@/lib/profit-range'

interface ProfitSortState {
  key: ProfitSortKey
  direction: ProfitSortDirection
}

const CNY = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

function money(value: number) {
  return `¥${CNY.format(value)}`
}

function percentText(value: number) {
  return `${value.toFixed(2)}%`
}

function rateText(value: number | null) {
  return value === null ? '—' : percentText(value)
}

function rateClass(value: number | null) {
  return value !== null && value < 0
    ? 'font-medium text-rose-600'
    : 'text-muted-foreground'
}

const SHIPPING_LABELS: Record<string, string> = {
  stock: '现货',
  sample: '现货样品',
  custom_sample: '定制打样',
  custom: '定制',
  purchase: '外采',
}

function shippingLabel(category: string | null | undefined) {
  if (!category) return '—'
  return SHIPPING_LABELS[category] ?? category
}

function isReceivedLossWarning(row: BusinessOrderProfitRow) {
  return Number(row.received_amount) > 0 && Number(row.profit_amount) < 0
}

/** 跳到「成本已结算」明细，用搜索框关键字（支持订单号/平台单号/发货单号）定位到该订单。 */
function settledOrdersHref(keyword: string) {
  return `/finance/settled-orders?q=${encodeURIComponent(keyword)}`
}

/** 分类筛选项：按固定业务顺序（现货→现货样品→定制打样→定制→外采）排，未知分类排后面，未分类放最后。 */
function buildCategoryOptions(rows: BusinessOrderProfitRow[]) {
  const present = new Set(rows.map((row) => row.shipping_category ?? ''))
  const known = Object.keys(SHIPPING_LABELS)
  const rank = (value: string) => {
    if (value === '') return known.length + 1
    const index = known.indexOf(value)
    return index === -1 ? known.length : index
  }
  return [...present]
    .sort((a, b) => {
      const diff = rank(a) - rank(b)
      return diff !== 0 ? diff : a.localeCompare(b, 'zh-CN')
    })
    .map((value) => ({ value, label: value ? shippingLabel(value) : '未分类' }))
}

/** 店铺 / 业务员筛选项：去重、去掉首尾空白、按中文拼音序。 */
function buildTextOptions(
  rows: BusinessOrderProfitRow[],
  pick: (row: BusinessOrderProfitRow) => string | null | undefined,
) {
  const values = new Set<string>()
  for (const row of rows) {
    const value = pick(row)?.trim()
    if (value) values.add(value)
  }
  return [...values]
    .sort((a, b) => a.localeCompare(b, 'zh-CN'))
    .map((value) => ({ value, label: value }))
}

function SortableHead({
  label,
  sortKey,
  sort,
  onSort,
}: {
  label: string
  sortKey: ProfitSortKey
  sort: ProfitSortState | null
  onSort: (key: ProfitSortKey) => void
}) {
  const active = sort?.key === sortKey
  const direction = active ? sort.direction : null
  return (
    <TableHead
      className="sticky top-0 z-20 bg-background p-0 text-right shadow-sm"
      aria-sort={direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : 'none'}
    >
      <button
        type="button"
        className="flex h-11 w-full select-none items-center justify-end gap-1 whitespace-nowrap px-2 hover:text-foreground"
        onClick={() => onSort(sortKey)}
        title={`${label}：点击切换升序/降序`}
      >
        <span>{label}</span>
        {direction === 'asc' ? (
          <ArrowUp className="h-3.5 w-3.5 shrink-0" />
        ) : direction === 'desc' ? (
          <ArrowDown className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <ArrowUpDown className="h-3.5 w-3.5 shrink-0 opacity-40" />
        )}
      </button>
    </TableHead>
  )
}

export function ProfitRowsTable({
  rows,
  rangeLabel,
  exportHref,
}: {
  rows: BusinessOrderProfitRow[]
  rangeLabel: string
  exportHref: string
}) {
  const hidden = useProfitHidden()
  const [sort, setSort] = useState<ProfitSortState | null>(null)
  // 表头「分类 / 店铺 / 业务员」三列多选筛选：空数组表示该列不限。
  const [categoryFilter, setCategoryFilter] = useState<string[]>([])
  const [shopFilter, setShopFilter] = useState<string[]>([])
  const [salespersonFilter, setSalespersonFilter] = useState<string[]>([])
  const tableRef = useRef<HTMLTableElement>(null)

  // 明细表默认只有 560px 高，滚轮一旦落在表内就被表格接管，页面停在半空、
  // 表头卡在屏幕中间只露出半屏。这里让表格高度跟着可视区走，并且只有当表格
  // 已经整屏铺满（贴到内容区顶部）后才接管滚轮：此前滚轮继续滚动页面，把表格
  // 「拉」到顶满一屏，之后才在表内滚动行。
  useEffect(() => {
    const scroller = tableRef.current?.parentElement
    const section = scroller?.closest('section')
    const main = scroller?.closest('main')
    if (!scroller || !section || !main) return

    // 高度按可视区精确计算：内容区高度 − 上下内边距 − 区块标题栏与边框。
    const fit = () => {
      const style = getComputedStyle(main)
      const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0)
      const chrome = section.clientHeight - scroller.offsetHeight
      const height = Math.max(120, Math.floor(main.clientHeight - padding - chrome - 2))
      const next = `${height}px`
      if (scroller.style.maxHeight !== next) scroller.style.maxHeight = next
    }

    const sync = () => {
      const atBottom = main.scrollTop + main.clientHeight >= main.scrollHeight - 4
      const fullyVisible =
        scroller.getBoundingClientRect().bottom <= main.getBoundingClientRect().bottom + 4
      const next = atBottom || fullyVisible ? 'auto' : 'hidden'
      if (scroller.style.overflowY !== next) scroller.style.overflowY = next
    }

    const onViewport = () => {
      fit()
      sync()
    }

    fit()
    sync()
    const observer = new ResizeObserver(onViewport)
    observer.observe(main)
    observer.observe(section)
    main.addEventListener('scroll', sync, { passive: true })
    window.addEventListener('resize', onViewport)
    // 后台标签页不派发 ResizeObserver，切回来时补算一次高度。
    document.addEventListener('visibilitychange', onViewport)
    return () => {
      observer.disconnect()
      main.removeEventListener('scroll', sync)
      window.removeEventListener('resize', onViewport)
      document.removeEventListener('visibilitychange', onViewport)
      scroller.style.maxHeight = ''
      scroller.style.overflowY = ''
    }
  }, [])

  const categoryOptions = useMemo(() => buildCategoryOptions(rows), [rows])
  const shopOptions = useMemo(() => buildTextOptions(rows, (row) => row.shop_name), [rows])
  const salespersonOptions = useMemo(
    () => buildTextOptions(rows, (row) => row.salesperson_name),
    [rows],
  )
  const hasActiveFilter =
    categoryFilter.length > 0 || shopFilter.length > 0 || salespersonFilter.length > 0

  // 先按三列筛选，再按数字列排序；统计与导出都以筛选后的行为准。
  const filteredRows = useMemo(
    () =>
      filterProfitRowsByColumns(rows, {
        categories: categoryFilter,
        shops: shopFilter,
        salespeople: salespersonFilter,
      }),
    [rows, categoryFilter, shopFilter, salespersonFilter],
  )
  const sortedRows = useMemo(
    () => (sort ? sortProfitRows(filteredRows, sort.key, sort.direction) : filteredRows),
    [filteredRows, sort],
  )
  const orderCount = useMemo(
    () => new Set(filteredRows.map((row) => row.order_id)).size,
    [filteredRows],
  )
  const warningCount = useMemo(
    () => filteredRows.filter(isReceivedLossWarning).length,
    [filteredRows],
  )

  // 导出链接带上当前排序与筛选，服务端按同一口径过滤并按同一顺序写 Excel。
  const exportParams = new URLSearchParams()
  if (sort) {
    exportParams.set('sort', sort.key)
    exportParams.set('direction', sort.direction)
  }
  for (const value of categoryFilter) exportParams.append('category', value)
  for (const value of shopFilter) exportParams.append('shop', value)
  for (const value of salespersonFilter) exportParams.append('salesperson', value)
  const exportQuery = exportParams.toString()
  const sortedExportHref = exportQuery
    ? `${exportHref}${exportHref.includes('?') ? '&' : '?'}${exportQuery}`
    : exportHref

  function clearFilters() {
    setCategoryFilter([])
    setShopFilter([])
    setSalespersonFilter([])
  }

  const toggleSort = (key: ProfitSortKey) =>
    setSort((current) =>
      current?.key === key
        ? { key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
        : { key, direction: 'asc' },
    )

  return (
    <section className="overflow-hidden rounded-xl border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3">
        <div>
          <h2 className="text-sm font-medium">双结清商品明细</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {rangeLabel} · 按已双结清商品行展示，同一订单现货与定制可分别结清 · 分类/店铺/业务员表头可多选筛选 · 点击数字表头可切换升序/降序
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {warningCount > 0 && (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2 py-1 text-[11.5px] font-medium text-rose-700"
              title="实收大于 0 但利润小于 0 的商品行，请核查成本、售价与费用"
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />
              实收亏损预警 {maskCountText(hidden, warningCount)} 行
            </span>
          )}
          <span className="text-xs text-muted-foreground">
            {hasActiveFilter
              ? `筛选后 ${maskCountText(hidden, filteredRows.length)} / 共 ${maskCountText(hidden, rows.length)} 个商品行`
              : `共 ${maskCountText(hidden, rows.length)} 个商品行`}
            {orderCount > 0 ? `（${maskCountText(hidden, orderCount)} 单）` : ''}
          </span>
          {hasActiveFilter && (
            <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>
              清空筛选
            </Button>
          )}
          {filteredRows.length > 0 && (
            <Button asChild type="button" variant="outline" size="sm">
              <a href={sortedExportHref}>
                <Download className="mr-1.5 h-4 w-4" />
                导出 Excel
              </a>
            </Button>
          )}
        </div>
      </div>
      {/* 宽度压缩：16 列横向滚动太长。前几轮把 SKU、归属名、亏损徽标并成一行后，
          列宽跟着内容涨，min-w 还会把表格托在 1780px。这里去掉 min-w 下限，让表格
          只按内容取宽，并把单元格水平内边距从 12px 收到 8px。
          水平内边距必须走 Table 上的后代选择器：直接给 TableCell 传 px-2 会被
          twMerge 判定为与基础 p-3 冲突而整条移除，连垂直内边距一起丢掉。
          只动水平方向，行高仍是单行；超长文本继续截断，悬停可看全。 */}
      <Table
        ref={tableRef}
        className="[&_td]:px-2"
        containerClassName="max-h-[calc(100vh_-_11rem)]"
      >
        {/* 表头统一不换行：自动列宽会把短表头压成竖排，把整行表头撑高。 */}
        <TableHeader className="[&_th]:whitespace-nowrap">
          <TableRow>
            <TableHead className="sticky top-0 z-20 bg-background px-2 shadow-sm">归属月</TableHead>
            <TableHead className="sticky top-0 z-20 bg-background px-2 shadow-sm">订单号</TableHead>
            <TableHead className="sticky top-0 z-20 bg-background px-2 shadow-sm">发货单号</TableHead>
            <TableHead className="sticky top-0 z-20 bg-background px-2 shadow-sm">商品</TableHead>
            {/* 分类 / 店铺 / 业务员：表头内嵌多选下拉（全选 / 反选 / 清空），前端即时筛选。
                弹层走 Portal 挂到 body，不会被表格的滚动容器裁掉。 */}
            <TableHead className="sticky top-0 z-20 bg-background px-1.5 shadow-sm">
              <MultiSelectFilter
                allLabel="分类"
                options={categoryOptions}
                selected={categoryFilter}
                onChange={setCategoryFilter}
                className="h-7 w-[100px] gap-1 px-1.5 text-xs font-normal"
              />
            </TableHead>
            <TableHead className="sticky top-0 z-20 bg-background px-1.5 shadow-sm">
              <MultiSelectFilter
                allLabel="店铺"
                options={shopOptions}
                selected={shopFilter}
                onChange={setShopFilter}
                className="h-7 w-[104px] gap-1 px-1.5 text-xs font-normal"
              />
            </TableHead>
            <TableHead className="sticky top-0 z-20 bg-background px-1.5 shadow-sm">
              <MultiSelectFilter
                allLabel="业务员"
                options={salespersonOptions}
                selected={salespersonFilter}
                onChange={setSalespersonFilter}
                className="h-7 w-[108px] gap-1 px-1.5 text-xs font-normal"
              />
            </TableHead>
            <SortableHead label="实收" sortKey="received_amount" sort={sort} onSort={toggleSort} />
            <SortableHead label="产品成本" sortKey="product_cost" sort={sort} onSort={toggleSort} />
            <SortableHead label="运费成本" sortKey="freight_cost" sort={sort} onSort={toggleSort} />
            <SortableHead label="利润" sortKey="profit_amount" sort={sort} onSort={toggleSort} />
            <SortableHead label="订单利润率" sortKey="profit_rate" sort={sort} onSort={toggleSort} />
            <SortableHead
              label="产品利润率"
              sortKey="product_profit_rate"
              sort={sort}
              onSort={toggleSort}
            />
            <SortableHead
              label="产品提成（业务员）"
              sortKey="salesperson_commission_amount"
              sort={sort}
              onSort={toggleSort}
            />
            <SortableHead
              label="主管分成"
              sortKey="supervisor_commission_amount"
              sort={sort}
              onSort={toggleSort}
            />
            <SortableHead
              label="运费提成"
              sortKey="freight_commission_amount"
              sort={sort}
              onSort={toggleSort}
            />
            <SortableHead label="手续费" sortKey="fee_amount" sort={sort} onSort={toggleSort} />
          </TableRow>
        </TableHeader>
        <TableBody>
          {sortedRows.map((row, index) => {
            const warning = isReceivedLossWarning(row)
            const orderProfitRate = profitRatePercent(row)
            const productProfitRate = productProfitRatePercent(row)
            return (
            <TableRow
              key={row.item_id ?? `${row.order_id}:${index}`}
              className={cn(warning && 'bg-rose-50/50 hover:bg-rose-50/70')}
            >
              <TableCell
                className={cn(
                  'relative whitespace-nowrap',
                  warning &&
                    'before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-rose-500',
                )}
              >
                {row.profit_period}
              </TableCell>
              <TableCell className="whitespace-nowrap font-medium">
                <span className="inline-flex items-center gap-1.5">
                  {warning && (
                    <AlertTriangle
                      className="h-3.5 w-3.5 shrink-0 text-rose-600"
                      aria-hidden
                    />
                  )}
                  <Link
                    href={settledOrdersHref(row.external_order_number || row.order_number)}
                    prefetch={false}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:underline"
                    title="在新页面打开成本已结算并查看该订单明细"
                  >
                    {row.external_order_number || row.order_number}
                  </Link>
                </span>
              </TableCell>
              {/* 发货单号：取订单登记的 daily_shipping_number，未登记显示占位符；超长截断，悬停看全。
                  有单号时点击同样跳到成本已结算并按该单号过滤。 */}
              <TableCell className="whitespace-nowrap">
                {row.shipping_number ? (
                  <Link
                    href={settledOrdersHref(row.shipping_number)}
                    prefetch={false}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block max-w-[140px] truncate hover:underline"
                    title={`${row.shipping_number}（在新页面打开成本已结算并查看该订单明细）`}
                  >
                    {row.shipping_number}
                  </Link>
                ) : (
                  <span className="block max-w-[140px] truncate">—</span>
                )}
              </TableCell>
              {/* 商品名与 SKU 同行：原先 SKU 单独占第二行，把每行行高撑高约 20px。
                  名称过长时截断；SKU 优先保留，超长才截断，悬停均可看全。
                  并成一行后这一列会变宽，所以整体宽度压缩时把两段的上限收紧
                  （320→280、120→96），常规长度仍能完整显示。 */}
              <TableCell className="whitespace-nowrap">
                <div className="flex max-w-[280px] items-baseline gap-1">
                  <span className="min-w-0 truncate font-medium" title={row.product_name ?? ''}>
                    {row.product_name || '—'}
                  </span>
                  {row.product_sku && (
                    <span
                      className="max-w-[96px] shrink-0 truncate text-xs text-muted-foreground"
                      title={row.product_sku}
                    >
                      {row.product_sku}
                    </span>
                  )}
                </div>
              </TableCell>
              <TableCell>
                <span className="inline-flex items-center whitespace-nowrap rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                  {shippingLabel(row.shipping_category)}
                </span>
              </TableCell>
              {/* 店铺 / 业务员原先会被自动列宽压到一两个字宽逐字换行，把行高撑到上
                  百像素；固定不换行后超长名称改为截断，悬停仍可看全。
                  整体宽度压缩时把上限收紧到 120 / 96：常见店名与人名仍能完整显示。 */}
              <TableCell className="whitespace-nowrap">
                <span className="block max-w-[120px] truncate" title={row.shop_name || undefined}>
                  {row.shop_name || '—'}
                </span>
              </TableCell>
              <TableCell className="whitespace-nowrap">
                <span
                  className="block max-w-[96px] truncate"
                  title={row.salesperson_name || undefined}
                >
                  {row.salesperson_name || '—'}
                </span>
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {maskMoneyText(hidden, money(row.received_amount))}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {maskMoneyText(hidden, money(row.product_cost))}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {maskMoneyText(hidden, money(row.freight_cost))}
              </TableCell>
              <TableCell
                className={cn(
                  'text-right tabular-nums',
                  warning ? 'font-semibold text-rose-600' : 'font-medium text-emerald-600',
                )}
              >
                {warning ? (
                  // 金额与「实收亏损」徽标同行：徽标原先独占第二行，把预警行行高撑到
                  // 65px；并成一行后与普通行一致。徽标不截断，悬停仍可看明细。
                  // 同一行在订单号列已有预警图标、行首有玫红竖条、整行有底色，这里
                  // 再放一个图标只是把列撑宽，宽度压缩时去掉，徽标内边距同时收紧。
                  <span
                    className="inline-flex items-center gap-1 whitespace-nowrap"
                    title={`实收 ${money(row.received_amount)}，利润 ${money(row.profit_amount)}：实收未能覆盖成本与费用`}
                  >
                    {maskMoneyText(hidden, money(row.profit_amount))}
                    <span className="shrink-0 rounded bg-rose-100 px-1 py-px text-[10px] font-medium leading-4 text-rose-700">
                      实收亏损
                    </span>
                  </span>
                ) : (
                  maskMoneyText(hidden, money(row.profit_amount))
                )}
              </TableCell>
              <TableCell
                className={cn('text-right tabular-nums', rateClass(orderProfitRate))}
              >
                {maskPercentText(hidden, rateText(orderProfitRate))}
              </TableCell>
              <TableCell
                className={cn('text-right tabular-nums', rateClass(productProfitRate))}
              >
                {maskPercentText(hidden, rateText(productProfitRate))}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {maskMoneyText(hidden, money(row.salesperson_commission_amount))}
              </TableCell>
              {/* 主管分成金额与归属人同行：归属人过长时截断，悬停可看全名。
                  并成一行后这一列会变宽，宽度压缩时把归属名上限收到 96px。 */}
              <TableCell className="whitespace-nowrap text-right tabular-nums">
                {row.supervisor_commission_amount > 0 ? (
                  <span className="inline-flex items-baseline gap-1">
                    <span>{maskMoneyText(hidden, money(row.supervisor_commission_amount))}</span>
                    <span
                      className="max-w-[96px] truncate text-[11px] text-muted-foreground"
                      title={row.supervisor_commission_name || undefined}
                    >
                      归属 {row.supervisor_commission_name || '主管'}
                    </span>
                  </span>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {maskMoneyText(hidden, money(row.freight_commission_amount))}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {maskMoneyText(hidden, money(row.fee_amount))}
              </TableCell>
            </TableRow>
            )
          })}
          {rows.length === 0 && (
            <TableRow>
              <TableCell colSpan={17} className="py-12 text-center text-muted-foreground">
                所选范围暂无双结清商品行
              </TableCell>
            </TableRow>
          )}
          {rows.length > 0 && filteredRows.length === 0 && (
            <TableRow>
              <TableCell colSpan={17} className="py-12 text-center text-muted-foreground">
                没有符合筛选条件的商品行
                <Button type="button" variant="link" size="sm" onClick={clearFilters}>
                  清空筛选
                </Button>
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </section>
  )
}
