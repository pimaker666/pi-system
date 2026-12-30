import type { SettledOrderRow } from '@/types'

/**
 * 发货分类标签：与 daily-orders 的 SHIPPING_LABELS 保持一致。
 * 本文件被 node:test 直接加载，不能引入带运行时依赖的模块（@/ 别名）。
 */
const SHIPPING_LABELS: Record<string, string> = {
  stock: '现货',
  sample: '现货样品',
  custom_sample: '定制打样',
  custom: '定制',
  purchase: '外采',
}

/**
 * 已结算订单汇总口径：
 * - 产品实收与台账一致：明细静态实收（为空时按行金额兜底）+ 未作废的产品行收款分摊；
 * - 对应实收累计所有可折算的产品实收，不受成本是否填写影响；美元订单缺汇率单独提示；
 * - 毛利只统计实收可折算且有结算成本的产品行（归档成本为 0 有效，空值不视为 0）；
 * - 毛利率以参与毛利计算的产品实收为分母，只算产品本身，不扣运费/提成/手续费。
 */

export const SETTLED_UNASSIGNED_SHOP = '未指定店铺'
export const SETTLED_UNGROUPED_PRODUCT = '(未分类)'
export const SETTLED_UNCATEGORIZED_SHIPPING = '(未分类)'
export const SETTLED_UNFILLED_COUNTRY = '(未填写)'

export const SETTLED_MULTI_DIMENSIONS = [
  { key: 'period', label: '结算年月' },
  { key: 'shop', label: '店铺' },
  { key: 'salesperson', label: '业务员' },
  { key: 'product', label: '产品' },
  { key: 'productGroup', label: '产品品类' },
  { key: 'shippingCategory', label: '发货分类' },
  { key: 'country', label: '国家' },
] as const

export type SettledMultiDimension = (typeof SETTLED_MULTI_DIMENSIONS)[number]['key']

export type SettledMultiDimensions = [
  SettledMultiDimension,
  SettledMultiDimension | null,
  SettledMultiDimension | null,
]

export interface SettledDimensionValue {
  key: string
  label: string
}

/** 多维总览把一行产品映射到指定维度；标签口径与单维汇总保持一致。 */
export function settledDimensionValue(
  row: SettledOrderRow,
  dimension: SettledMultiDimension,
): SettledDimensionValue {
  switch (dimension) {
    case 'period':
      return { key: row.period, label: row.period }
    case 'shop': {
      const label = row.shop_name?.trim() || SETTLED_UNASSIGNED_SHOP
      return { key: label, label }
    }
    case 'salesperson': {
      const label = row.salesperson_name.trim() || '未指定业务员'
      return { key: label, label }
    }
    case 'product': {
      const label = row.product_name.trim() || '未命名产品'
      return { key: label.toLocaleLowerCase(), label }
    }
    case 'productGroup': {
      const key = row.product_group_id?.trim() || 'ungrouped'
      return {
        key,
        label: row.product_group_name?.trim() || SETTLED_UNGROUPED_PRODUCT,
      }
    }
    case 'shippingCategory': {
      if (!row.shipping_category) {
        return { key: 'uncategorized', label: SETTLED_UNCATEGORIZED_SHIPPING }
      }
      return {
        key: row.shipping_category,
        label: SHIPPING_LABELS[row.shipping_category] ?? row.shipping_category,
      }
    }
    case 'country': {
      const label = row.country?.trim() || SETTLED_UNFILLED_COUNTRY
      return { key: row.country?.trim() || '', label }
    }
  }
}

const round4 = (value: number) => Math.round(value * 10000) / 10000

export interface SettledMoney {
  revenue: number
  cost: number
  /** 仅累计有结算成本的实收，用作毛利率与成本占比的同口径分母。 */
  profitRevenue: number
  profit: number | null
  margin: number | null
}

export interface SettledOrderTotals extends SettledMoney {
  orderCount: number
  lineCount: number
  quantity: number
  averageOrderRevenue: number | null
}

export interface SettledPeriodSummary extends SettledMoney {
  period: string
  orderCount: number
  lineCount: number
  quantity: number
  /** 相对上一个自然月的毛利环比（%）；没有可比月份或上期为 0 时为空。 */
  profitChange: number | null
}

export interface SettledDimensionSummary extends SettledMoney {
  key: string
  label: string
  sublabel: string | null
  orderCount: number
  lineCount: number
  quantity: number
}

export interface SettledSkippedLines {
  /** 美元订单缺订单汇率的产品行 / 订单数。 */
  missingRateLineCount: number
  missingRateOrderCount: number
  /** 实收可折算但缺有效结算成本，只计实收、不计毛利的产品行。 */
  revenueOnlyLineCount: number
}

export interface SettledRatePlan {
  totalOrders: number
  usdOrders: number
  cnyOrders: number
  /** 当前筛选内全部美元订单（含已特别关闭）。 */
  usdOrderIds: string[]
  /** 可写入汇率的美元订单（排除已特别关闭）。 */
  editableUsdOrderIds: string[]
  /** 已特别关闭、数据库冻结不能改汇率的美元订单。 */
  lockedUsdOrderIds: string[]
  /** 全部美元订单里缺汇率的订单。 */
  missingRateOrderIds: string[]
  /** 可写订单里缺汇率的订单。 */
  editableMissingRateOrderIds: string[]
  editableRatedUsdOrderCount: number
  /** 已冻结且缺汇率的美元订单数。 */
  lockedMissingRateOrderCount: number
  /** 最近一笔已填汇率订单的汇率，作为输入框默认值。 */
  suggestedRate: number | null
}

export interface SettledOrderSummary {
  totals: SettledOrderTotals
  monthly: SettledPeriodSummary[]
  shops: SettledDimensionSummary[]
  salespeople: SettledDimensionSummary[]
  products: SettledDimensionSummary[]
  productGroups: SettledDimensionSummary[]
  shippingCategories: SettledDimensionSummary[]
  countries: SettledDimensionSummary[]
  skipped: SettledSkippedLines
  ratePlan: SettledRatePlan
}

/** 单行产品实收折算人民币；美元订单缺汇率时返回 null。 */
export function settledLineRevenueCny(row: SettledOrderRow): number | null {
  const received = row.product_received_amount
  if (received == null || !Number.isFinite(received)) return null
  if (row.currency === 'CNY') return received
  const rate = row.exchange_rate_to_cny
  if (rate == null || !Number.isFinite(rate) || rate <= 0) return null
  return round4(received * rate)
}

/** 实收独立统计；只有可折算实收与有效结算成本可配对时才计算毛利。 */
export function settledLineMoney(row: SettledOrderRow): { revenue: number | null; cost: number | null } {
  const revenue = settledLineRevenueCny(row)
  const cost = row.total_cost
  return {
    revenue,
    cost: revenue != null && cost != null && Number.isFinite(cost) && cost >= 0 ? cost : null,
  }
}

export interface SettledPaymentAllocation {
  order_item_id: string | null
  allocation_target: string
  amount: number | string
  voided_at: string | null
  transfer?: { voided_at: string | null } | null
}

/**
 * 产品行收款分摊：与台账 businessOrderAllocationBreakdown 一致，
 * 只取未作废、所属转账未作废、落到具体产品行的分摊，按产品行汇总。
 */
export function sumActiveItemAllocations(
  allocations: SettledPaymentAllocation[],
): Map<string, number> {
  const byItem = new Map<string, number>()
  for (const allocation of allocations) {
    if (allocation.voided_at || allocation.transfer?.voided_at) continue
    if (allocation.allocation_target !== 'item' || !allocation.order_item_id) continue
    const amount = Number(allocation.amount)
    if (!Number.isFinite(amount) || amount === 0) continue
    const itemId = allocation.order_item_id
    byItem.set(itemId, round4((byItem.get(itemId) ?? 0) + amount))
  }
  return byItem
}

/** 明细静态产品实收；0034 之前的历史行按行金额兜底。 */
export function settledItemStaticReceived(
  productReceivedAmount: number | null,
  lineAmount: number | null,
): number | null {
  if (productReceivedAmount != null && Number.isFinite(productReceivedAmount)) {
    return productReceivedAmount
  }
  if (lineAmount != null && Number.isFinite(lineAmount)) return lineAmount
  return null
}

function marginOf(profit: number, revenue: number): number | null {
  if (!Number.isFinite(revenue) || revenue <= 0) return null
  return profit / revenue
}

export interface SettledAccumulator {
  revenue: number
  cost: number
  profitRevenue: number
  profit: number | null
  orderIds: Set<string>
  lineCount: number
  quantity: number
}

export function createSettledAccumulator(): SettledAccumulator {
  return { revenue: 0, cost: 0, profitRevenue: 0, profit: null, orderIds: new Set(), lineCount: 0, quantity: 0 }
}

export function settledMoneyOf(acc: SettledAccumulator): SettledMoney {
  const revenue = round4(acc.revenue)
  const cost = round4(acc.cost)
  const profitRevenue = round4(acc.profitRevenue)
  const profit = acc.profit == null ? null : round4(acc.profit)
  return { revenue, cost, profitRevenue, profit, margin: profit == null ? null : marginOf(profit, profitRevenue) }
}

/** 汇总分析和多维总览共用：先计实收，再用同一组可配对的行累计毛利与分母。 */
export function addSettledRow(
  acc: SettledAccumulator,
  row: SettledOrderRow,
  { revenue, cost } = settledLineMoney(row),
) {
  acc.orderIds.add(row.order_id)
  acc.lineCount += 1
  acc.quantity += row.quantity
  if (revenue == null) return
  acc.revenue += revenue
  if (cost == null) return
  acc.cost += cost
  acc.profitRevenue += revenue
  acc.profit = (acc.profit ?? 0) + (revenue - cost)
}

export function summarizeSettledOrders(rows: SettledOrderRow[]): SettledOrderSummary {
  const totalsAcc = createSettledAccumulator()
  const monthlyMap = new Map<string, SettledAccumulator>()
  const shopMap = new Map<string, { acc: SettledAccumulator; label: string; sublabel: string | null }>()
  const salespersonMap = new Map<string, { acc: SettledAccumulator; label: string }>()
  const productMap = new Map<
    string,
    { acc: SettledAccumulator; label: string; skus: Set<string> }
  >()
  const productGroupMap = new Map<string, { acc: SettledAccumulator; label: string }>()
  const shippingCategoryMap = new Map<string, { acc: SettledAccumulator; label: string }>()
  const countryMap = new Map<string, { acc: SettledAccumulator; label: string }>()

  let missingRateLineCount = 0
  let revenueOnlyLineCount = 0
  const missingRateOrderIds = new Set<string>()

  const orders = new Map<string, { currency: SettledOrderRow['currency']; closed: boolean }>()
  let suggestedRate: number | null = null
  let suggestedAt = ''

  for (const row of rows) {
    const existingOrder = orders.get(row.order_id)
    if (!existingOrder) {
      orders.set(row.order_id, {
        currency: row.currency,
        closed: row.order_closed_at != null,
      })
    }

    if (
      row.currency !== 'CNY' &&
      row.exchange_rate_to_cny != null &&
      row.settled_at >= suggestedAt
    ) {
      suggestedRate = row.exchange_rate_to_cny
      suggestedAt = row.settled_at
    }

    const lineMoney = settledLineMoney(row)
    const rate = row.exchange_rate_to_cny
    if (row.currency !== 'CNY' && (rate == null || !Number.isFinite(rate) || rate <= 0)) {
      missingRateLineCount += 1
      missingRateOrderIds.add(row.order_id)
    } else if (lineMoney.revenue != null && lineMoney.cost == null) {
      revenueOnlyLineCount += 1
    }

    addSettledRow(totalsAcc, row, lineMoney)

    let monthAcc = monthlyMap.get(row.period)
    if (!monthAcc) {
      monthAcc = createSettledAccumulator()
      monthlyMap.set(row.period, monthAcc)
    }
    addSettledRow(monthAcc, row, lineMoney)

    const shopKey = row.shop_name?.trim() || SETTLED_UNASSIGNED_SHOP
    let shop = shopMap.get(shopKey)
    if (!shop) {
      shop = { acc: createSettledAccumulator(), label: shopKey, sublabel: row.shop_group_name }
      shopMap.set(shopKey, shop)
    }
    addSettledRow(shop.acc, row, lineMoney)

    const salespersonKey = row.salesperson_name?.trim() || '未指定业务员'
    let salesperson = salespersonMap.get(salespersonKey)
    if (!salesperson) {
      salesperson = { acc: createSettledAccumulator(), label: salespersonKey }
      salespersonMap.set(salespersonKey, salesperson)
    }
    addSettledRow(salesperson.acc, row, lineMoney)

    const productKey = row.product_name.trim().toLocaleLowerCase() || '未命名产品'
    let product = productMap.get(productKey)
    if (!product) {
      product = { acc: createSettledAccumulator(), label: row.product_name.trim() || '未命名产品', skus: new Set() }
      productMap.set(productKey, product)
    }
    if (row.product_sku.trim()) product.skus.add(row.product_sku.trim())
    addSettledRow(product.acc, row, lineMoney)

    const productGroupKey = row.product_group_id?.trim() || 'ungrouped'
    let productGroup = productGroupMap.get(productGroupKey)
    if (!productGroup) {
      productGroup = {
        acc: createSettledAccumulator(),
        label: row.product_group_name?.trim() || SETTLED_UNGROUPED_PRODUCT,
      }
      productGroupMap.set(productGroupKey, productGroup)
    }
    addSettledRow(productGroup.acc, row, lineMoney)

    const shippingKey = row.shipping_category ?? 'uncategorized'
    let shipping = shippingCategoryMap.get(shippingKey)
    if (!shipping) {
      shipping = {
        acc: createSettledAccumulator(),
        label: row.shipping_category
          ? SHIPPING_LABELS[row.shipping_category]
          : SETTLED_UNCATEGORIZED_SHIPPING,
      }
      shippingCategoryMap.set(shippingKey, shipping)
    }
    addSettledRow(shipping.acc, row, lineMoney)

    const countryKey = row.country?.trim() || ''
    let country = countryMap.get(countryKey)
    if (!country) {
      country = {
        acc: createSettledAccumulator(),
        label: countryKey || SETTLED_UNFILLED_COUNTRY,
      }
      countryMap.set(countryKey, country)
    }
    addSettledRow(country.acc, row, lineMoney)
  }

  const totalsMoney = settledMoneyOf(totalsAcc)
  const totals: SettledOrderTotals = {
    ...totalsMoney,
    orderCount: totalsAcc.orderIds.size,
    lineCount: totalsAcc.lineCount,
    quantity: round4(totalsAcc.quantity),
    averageOrderRevenue:
      totalsAcc.orderIds.size > 0 && totalsMoney.revenue > 0
        ? round4(totalsMoney.revenue / totalsAcc.orderIds.size)
        : null,
  }

  const monthly: SettledPeriodSummary[] = [...monthlyMap.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([period, acc]) => {
      const money = settledMoneyOf(acc)
      return {
        ...money,
        period,
        orderCount: acc.orderIds.size,
        lineCount: acc.lineCount,
        quantity: round4(acc.quantity),
        profitChange: null,
      }
    })
  const monthlyByPeriod = new Map(monthly.map((item) => [item.period, item]))
  for (const item of monthly) {
    const previous = previousPeriod(item.period)
    const previousItem = previous ? monthlyByPeriod.get(previous) : undefined
    if (item.profit != null && previousItem?.profit != null && previousItem.profit !== 0) {
      item.profitChange = (item.profit - previousItem.profit) / Math.abs(previousItem.profit)
    }
  }

  const toDimension = (
    entries: Iterable<[string, { acc: SettledAccumulator; label: string; sublabel?: string | null }]>,
  ): SettledDimensionSummary[] =>
    [...entries]
      .map(([key, entry]) => ({
        ...settledMoneyOf(entry.acc),
        key,
        label: entry.label,
        sublabel: entry.sublabel ?? null,
        orderCount: entry.acc.orderIds.size,
        lineCount: entry.acc.lineCount,
        quantity: round4(entry.acc.quantity),
      }))
      .sort((a, b) => (b.profit ?? -Infinity) - (a.profit ?? -Infinity) || b.revenue - a.revenue)

  const shops = toDimension(shopMap.entries())
  const salespeople = toDimension(salespersonMap.entries())
  const products = toDimension(
    [...productMap.entries()].map(([key, entry]) => [
      key,
      {
        acc: entry.acc,
        label: entry.label,
        sublabel: entry.skus.size === 1 ? [...entry.skus][0] : null,
      },
    ] as [string, { acc: SettledAccumulator; label: string; sublabel: string | null }]),
  )

  const usdOrderIds: string[] = []
  const lockedUsdOrderIds: string[] = []
  let cnyOrders = 0
  for (const [orderId, order] of orders) {
    if (order.currency === 'CNY') {
      cnyOrders += 1
      continue
    }
    usdOrderIds.push(orderId)
    if (order.closed) lockedUsdOrderIds.push(orderId)
  }
  const missingRateOrderIdsInFilter = usdOrderIds.filter((id) => missingRateOrderIds.has(id))
  const lockedSet = new Set(lockedUsdOrderIds)
  const editableUsdOrderIds = usdOrderIds.filter((id) => !lockedSet.has(id))
  const editableMissingRateOrderIds = editableUsdOrderIds.filter((id) =>
    missingRateOrderIds.has(id),
  )

  return {
    totals,
    monthly,
    shops,
    salespeople,
    products,
    productGroups: toDimension(productGroupMap.entries()),
    shippingCategories: toDimension(shippingCategoryMap.entries()),
    countries: toDimension(countryMap.entries()),
    skipped: {
      missingRateLineCount,
      missingRateOrderCount: missingRateOrderIdsInFilter.length,
      revenueOnlyLineCount,
    },
    ratePlan: {
      totalOrders: orders.size,
      usdOrders: usdOrderIds.length,
      cnyOrders,
      usdOrderIds,
      editableUsdOrderIds,
      lockedUsdOrderIds,
      missingRateOrderIds: missingRateOrderIdsInFilter,
      editableMissingRateOrderIds,
      editableRatedUsdOrderCount: editableUsdOrderIds.length - editableMissingRateOrderIds.length,
      lockedMissingRateOrderCount: lockedUsdOrderIds.filter((id) =>
        missingRateOrderIds.has(id),
      ).length,
      suggestedRate,
    },
  }
}

/** YYYY-MM 的上一个自然月。 */
export function previousPeriod(period: string): string | null {
  const match = /^(\d{4})-(\d{2})$/.exec(period)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  if (month < 1 || month > 12) return null
  return month === 1
    ? `${year - 1}-12`
    : `${year}-${String(month - 1).padStart(2, '0')}`
}

/** 导出文件名用的年月范围标签。 */
export function formatSettledPeriodLabel(
  periodFrom: string | null,
  periodTo: string | null,
): string {
  if (periodFrom && periodTo) {
    return periodFrom === periodTo ? periodFrom : `${periodFrom}至${periodTo}`
  }
  if (periodFrom) return `${periodFrom}起`
  if (periodTo) return `${periodTo}止`
  return '全部年月'
}
