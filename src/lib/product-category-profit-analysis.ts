import type { BusinessOrderProfitRow } from '@/lib/business-order-profit-query'
import {
  summarizeCustomerBusinessLines,
  type CustomerBusinessLineSummary,
} from './customer-profit-analysis.ts'

/**
 * 产品品类利润分布：按产品品类（产品分组）聚合，并在品类内部区分发货分类。
 * 只做聚合展示，不改动任何利润计算口径；金额均为折算后人民币。
 */

export const UNGROUPED_CATEGORY_LABEL = '(未分类)'

/** 非实际品类的汇总分组，仅从四象限散点分析中剔除，不影响其他品类汇总口径。 */
export const QUADRANT_EXCLUDED_CATEGORY_NAMES = ['其他', '其他费用'] as const
const QUADRANT_EXCLUDED_CATEGORY_NAME_SET = new Set<string>(QUADRANT_EXCLUDED_CATEGORY_NAMES)

export function filterRowsForCategoryQuadrant(
  rows: BusinessOrderProfitRow[],
): BusinessOrderProfitRow[] {
  return rows.filter((row) => {
    const groupId = row.product_group_id?.trim()
    if (!groupId) return true
    const name = row.product_group_name?.trim()
    return !name || !QUADRANT_EXCLUDED_CATEGORY_NAME_SET.has(name)
  })
}

/** 发货分类固定顺序，与订单录入/提成规则口径一致；未填写归入「未分类」。 */
export const SHIPPING_CATEGORY_OPTIONS = [
  { key: 'stock', label: '现货' },
  { key: 'sample', label: '现货样品' },
  { key: 'custom_sample', label: '定制打样' },
  { key: 'custom', label: '定制' },
  { key: 'purchase', label: '外采' },
  { key: 'uncategorized', label: '未分类' },
] as const

export type ShippingCategoryKey = (typeof SHIPPING_CATEGORY_OPTIONS)[number]['key']

export function shippingCategoryKeyOf(row: BusinessOrderProfitRow): ShippingCategoryKey {
  const value = row.shipping_category?.trim()
  if (
    value === 'stock' ||
    value === 'sample' ||
    value === 'custom_sample' ||
    value === 'custom' ||
    value === 'purchase'
  ) {
    return value
  }
  return 'uncategorized'
}

export function filterRowsByShippingCategory(
  rows: BusinessOrderProfitRow[],
  key: ShippingCategoryKey | 'all',
): BusinessOrderProfitRow[] {
  if (key === 'all') return rows
  return rows.filter((row) => shippingCategoryKeyOf(row) === key)
}

/** 四象限按板块拆分：定制 = 定制 + 定制打样，现货 = 现货 + 现货样品。 */
export const SHIPPING_GROUPS = {
  custom: { label: '定制板块', note: '定制 + 定制打样', keys: ['custom', 'custom_sample'] },
  stock: { label: '现货板块', note: '现货 + 现货样品', keys: ['stock', 'sample'] },
} as const

export type ShippingGroupKey = keyof typeof SHIPPING_GROUPS

export function filterRowsByShippingGroup(
  rows: BusinessOrderProfitRow[],
  group: ShippingGroupKey,
): BusinessOrderProfitRow[] {
  const keys: readonly ShippingCategoryKey[] = SHIPPING_GROUPS[group].keys
  return rows.filter((row) => keys.includes(shippingCategoryKeyOf(row)))
}

export interface ProductCategoryShippingSlice {
  key: ShippingCategoryKey
  label: string
  received: number
  profit: number
  margin: number | null
  orderCount: number
  lineCount: number
  quantity: number
}

export interface ProductCategoryProfit {
  key: string
  name: string
  received: number
  profit: number
  margin: number | null
  orderCount: number
  lineCount: number
  quantity: number
  /** 品类内成交产品数（按 SKU 归集，无 SKU 按名称）。 */
  productCount: number
  shipping: ProductCategoryShippingSlice[]
}

export interface ProductCategoryTotals {
  categoryCount: number
  productCount: number
  orderCount: number
  lineCount: number
  received: number
  profit: number
  margin: number | null
  quantity: number
}

export interface ProductConcentrationRow {
  label: string
  count: number
  received: number
  profit: number
  receivedShare: number
  profitShare: number
}

export interface ProductCategoryQuadrantPoint extends ProductCategoryProfit {
  xValue: number
  marginValue: number
}

export interface ProductCategoryQuadrant {
  points: ProductCategoryQuadrantPoint[]
  amountSplit: number
  marginSplit: number
  counts: {
    core: number
    scale: number
    potential: number
    longTail: number
  }
  excludedCount: number
}

export interface ProductCategoryMarginBucket {
  key: string
  label: string
  categoryCount: number
  received: number
  profit: number
  margin: number | null
  receivedShare: number
  profitShare: number
}

export interface ProductCategoryProfitAnalysis {
  categories: ProductCategoryProfit[]
  totals: ProductCategoryTotals
  topCategories: ProductCategoryProfit[]
  concentration: ProductConcentrationRow[]
  quadrant: ProductCategoryQuadrant
  marginBuckets: ProductCategoryMarginBucket[]
  /** 当前业务线下各发货分类的整体汇总（不受发货分类筛选影响）。 */
  shippingTotals: ProductCategoryShippingSlice[]
  businessLines: CustomerBusinessLineSummary[]
  topCategorySay: {
    name: string
    receivedShare: number
    profitShare: number
  } | null
}

const round4 = (value: number) => Math.round((value + Number.EPSILON) * 10000) / 10000

function safeMargin(profit: number, received: number): number | null {
  if (!Number.isFinite(received) || received <= 0) return null
  return round4((profit / received) * 100)
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle]
}

function productKeyOf(row: BusinessOrderProfitRow): string {
  const sku = row.product_sku?.trim()
  if (sku) return `sku:${sku}`
  return `name:${row.product_name?.trim() || '未命名商品'}`
}

interface ShippingAccumulator {
  received: number
  profit: number
  orderIds: Set<string>
  lineCount: number
  quantity: number
}

interface CategoryAccumulator {
  name: string
  received: number
  profit: number
  orderIds: Set<string>
  lineCount: number
  quantity: number
  productKeys: Set<string>
  shipping: Map<ShippingCategoryKey, ShippingAccumulator>
}

function newShippingAccumulator(): ShippingAccumulator {
  return {
    received: 0,
    profit: 0,
    orderIds: new Set<string>(),
    lineCount: 0,
    quantity: 0,
  }
}

function accumulateShipping(
  target: ShippingAccumulator,
  row: BusinessOrderProfitRow,
): void {
  target.received += Number(row.received_amount) || 0
  target.profit += Number(row.profit_amount) || 0
  target.orderIds.add(row.order_id)
  target.lineCount += 1
  target.quantity += Number(row.quantity) || 0
}

function shippingSlicesOf(
  accumulator: Map<ShippingCategoryKey, ShippingAccumulator>,
): ProductCategoryShippingSlice[] {
  return SHIPPING_CATEGORY_OPTIONS.map((option) => {
    const entry = accumulator.get(option.key) ?? newShippingAccumulator()
    const received = round4(entry.received)
    const profit = round4(entry.profit)
    return {
      key: option.key,
      label: option.label,
      received,
      profit,
      margin: safeMargin(profit, received),
      orderCount: entry.orderIds.size,
      lineCount: entry.lineCount,
      quantity: round4(entry.quantity),
    }
  })
}

function buildCategories(rows: BusinessOrderProfitRow[]): ProductCategoryProfit[] {
  const map = new Map<string, CategoryAccumulator>()

  for (const row of rows) {
    const groupId = row.product_group_id?.trim() || ''
    const key = groupId || 'ungrouped'
    const name =
      (groupId ? row.product_group_name?.trim() : null) ||
      (groupId ? '未命名品类' : UNGROUPED_CATEGORY_LABEL)
    let entry = map.get(key)
    if (!entry) {
      entry = {
        name,
        received: 0,
        profit: 0,
        orderIds: new Set<string>(),
        lineCount: 0,
        quantity: 0,
        productKeys: new Set<string>(),
        shipping: new Map<ShippingCategoryKey, ShippingAccumulator>(),
      }
      map.set(key, entry)
    }
    entry.received += Number(row.received_amount) || 0
    entry.profit += Number(row.profit_amount) || 0
    entry.orderIds.add(row.order_id)
    entry.lineCount += 1
    entry.quantity += Number(row.quantity) || 0
    entry.productKeys.add(productKeyOf(row))

    const shippingKey = shippingCategoryKeyOf(row)
    let slice = entry.shipping.get(shippingKey)
    if (!slice) {
      slice = newShippingAccumulator()
      entry.shipping.set(shippingKey, slice)
    }
    accumulateShipping(slice, row)
  }

  return [...map.entries()]
    .map(([key, entry]) => {
      const received = round4(entry.received)
      const profit = round4(entry.profit)
      return {
        key,
        name: entry.name,
        received,
        profit,
        margin: safeMargin(profit, received),
        orderCount: entry.orderIds.size,
        lineCount: entry.lineCount,
        quantity: round4(entry.quantity),
        productCount: entry.productKeys.size,
        shipping: shippingSlicesOf(entry.shipping),
      }
    })
    .sort((left, right) => right.received - left.received || left.name.localeCompare(right.name))
}

function buildTotals(
  rows: BusinessOrderProfitRow[],
  categories: ProductCategoryProfit[],
): ProductCategoryTotals {
  const received = round4(categories.reduce((sum, item) => sum + item.received, 0))
  const profit = round4(categories.reduce((sum, item) => sum + item.profit, 0))
  return {
    categoryCount: categories.length,
    productCount: new Set(rows.map(productKeyOf)).size,
    orderCount: new Set(rows.map((row) => row.order_id)).size,
    lineCount: rows.length,
    received,
    profit,
    margin: safeMargin(profit, received),
    quantity: round4(categories.reduce((sum, item) => sum + item.quantity, 0)),
  }
}

export function summarizeShippingCategories(
  rows: BusinessOrderProfitRow[],
): ProductCategoryShippingSlice[] {
  const accumulator = new Map<ShippingCategoryKey, ShippingAccumulator>()
  for (const row of rows) {
    const key = shippingCategoryKeyOf(row)
    let slice = accumulator.get(key)
    if (!slice) {
      slice = newShippingAccumulator()
      accumulator.set(key, slice)
    }
    accumulateShipping(slice, row)
  }
  return shippingSlicesOf(accumulator)
}

function buildConcentration(
  categories: ProductCategoryProfit[],
  totals: ProductCategoryTotals,
): ProductConcentrationRow[] {
  const sorted = [...categories].sort((left, right) => right.received - left.received)
  const limits = [1, 5, 10, 20, 50].filter((limit) => limit < sorted.length)
  const rows: ProductConcentrationRow[] = limits.map((limit) => {
    const slice = sorted.slice(0, limit)
    const received = slice.reduce((sum, item) => sum + item.received, 0)
    const profit = slice.reduce((sum, item) => sum + item.profit, 0)
    return {
      label: `TOP${limit}`,
      count: limit,
      received,
      profit,
      receivedShare: totals.received > 0 ? (received / totals.received) * 100 : 0,
      profitShare: totals.profit !== 0 ? (profit / totals.profit) * 100 : 0,
    }
  })
  rows.push({
    label: '全部品类',
    count: sorted.length,
    received: totals.received,
    profit: totals.profit,
    receivedShare: totals.received > 0 ? 100 : 0,
    profitShare: totals.profit !== 0 ? 100 : 0,
  })
  return rows
}

function buildQuadrant(
  categories: ProductCategoryProfit[],
  totals: ProductCategoryTotals,
): ProductCategoryQuadrant {
  const points: ProductCategoryQuadrantPoint[] = categories
    .filter((item) => item.received > 0 && item.margin !== null && Number.isFinite(item.margin))
    .map((item) => ({
      ...item,
      xValue: item.received,
      marginValue: item.margin as number,
    }))
  const amountSplit = median(points.map((point) => point.xValue))
  const marginSplit = totals.margin ?? 0
  const counts = { core: 0, scale: 0, potential: 0, longTail: 0 }
  for (const point of points) {
    const highAmount = point.xValue >= amountSplit
    const highMargin = point.marginValue >= marginSplit
    if (highAmount && highMargin) counts.core += 1
    else if (highAmount) counts.scale += 1
    else if (highMargin) counts.potential += 1
    else counts.longTail += 1
  }
  return {
    points,
    amountSplit,
    marginSplit,
    counts,
    excludedCount: categories.length - points.length,
  }
}

const MARGIN_BANDS: Array<{ key: string; label: string; min: number; max: number }> = [
  { key: 'loss', label: '< 0%', min: -Infinity, max: 0 },
  { key: 'low', label: '0–10%', min: 0, max: 10 },
  { key: 'mid', label: '10–20%', min: 10, max: 20 },
  { key: 'high', label: '20–30%', min: 20, max: 30 },
  { key: 'top', label: '≥ 30%', min: 30, max: Infinity },
]

function buildMarginBuckets(
  categories: ProductCategoryProfit[],
  totals: ProductCategoryTotals,
): ProductCategoryMarginBucket[] {
  const withMargin = categories.filter(
    (item) => item.margin !== null && Number.isFinite(item.margin),
  )
  return MARGIN_BANDS.map((band) => {
    const items = withMargin.filter((item) => {
      const margin = item.margin as number
      return margin >= band.min && margin < band.max
    })
    const received = items.reduce((sum, item) => sum + item.received, 0)
    const profit = items.reduce((sum, item) => sum + item.profit, 0)
    return {
      key: band.key,
      label: band.label,
      categoryCount: items.length,
      received: round4(received),
      profit: round4(profit),
      margin: safeMargin(profit, received),
      receivedShare: totals.received > 0 ? (received / totals.received) * 100 : 0,
      profitShare: totals.profit !== 0 ? (profit / totals.profit) * 100 : 0,
    }
  })
}

export function buildProductCategoryProfitAnalysis(
  rows: BusinessOrderProfitRow[],
): ProductCategoryProfitAnalysis {
  const categories = buildCategories(rows)
  const totals = buildTotals(rows, categories)
  const top = categories[0]
  return {
    categories,
    totals,
    topCategories: categories.slice(0, 10),
    concentration: buildConcentration(categories, totals),
    quadrant: buildQuadrant(categories, totals),
    marginBuckets: buildMarginBuckets(categories, totals),
    shippingTotals: summarizeShippingCategories(rows),
    businessLines: summarizeCustomerBusinessLines(rows),
    topCategorySay: top
      ? {
          name: top.name,
          receivedShare: totals.received > 0 ? (top.received / totals.received) * 100 : 0,
          profitShare: totals.profit !== 0 ? (top.profit / totals.profit) * 100 : 0,
        }
      : null,
  }
}
