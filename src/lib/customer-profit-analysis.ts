import type { BusinessOrderProfitRow } from '@/lib/business-order-profit-query'

/** 客户利润分析只做聚合展示，不改动任何利润计算口径。 */
export interface CustomerProfitCustomer {
  key: string
  customerId: string | null
  name: string
  /** 客户档案当前国家（原始值）；未绑定时为 null。 */
  country: string | null
  received: number
  profit: number
  margin: number | null
  orderCount: number
  lineCount: number
}

export interface CustomerProfitTotals {
  customerCount: number
  orderCount: number
  lineCount: number
  received: number
  profit: number
  margin: number | null
}

export interface CustomerConcentrationRow {
  label: string
  count: number
  received: number
  profit: number
  receivedShare: number
  profitShare: number
}

export interface CustomerQuadrantPoint extends CustomerProfitCustomer {
  /** 仅包含实收为正、利润率可计算的客户。 */
  xValue: number
  marginValue: number
}

export interface CustomerProfitQuadrant {
  points: CustomerQuadrantPoint[]
  /** 以客户实收中位数划分高/低金额。 */
  amountSplit: number
  /** 以整体加权利润率划分高/低利润。 */
  marginSplit: number
  counts: {
    core: number
    scale: number
    potential: number
    longTail: number
  }
  excludedCount: number
}

export interface CustomerOrderTier {
  key: string
  label: string
  orderCount: number
  received: number
  profit: number
  margin: number | null
  receivedShare: number
}

/** 业务线：cn=1688（人民币订单），intl=国际站（美元订单）。 */
export type CustomerBusinessLine = 'cn' | 'intl'

export interface CustomerBusinessLineSummary {
  line: CustomerBusinessLine
  label: string
  customerCount: number
  orderCount: number
  received: number
  profit: number
  margin: number | null
}

export interface CustomerProfitAnalysis {
  customers: CustomerProfitCustomer[]
  totals: CustomerProfitTotals
  topCustomers: CustomerProfitCustomer[]
  concentration: CustomerConcentrationRow[]
  quadrant: CustomerProfitQuadrant
  orderTiers: CustomerOrderTier[]
  businessLines: CustomerBusinessLineSummary[]
  topCustomerSay: {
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

function quantile(sortedValues: number[], ratio: number): number {
  if (sortedValues.length === 0) return 0
  const position = (sortedValues.length - 1) * ratio
  const lower = Math.floor(position)
  const upper = Math.ceil(position)
  if (lower === upper) return sortedValues[lower]
  const weight = position - lower
  return sortedValues[lower] * (1 - weight) + sortedValues[upper] * weight
}

function buildCustomers(rows: BusinessOrderProfitRow[]): CustomerProfitCustomer[] {
  const map = new Map<
    string,
    {
      customerId: string | null
      name: string
      country: string | null
      received: number
      profit: number
      orderIds: Set<string>
      lineCount: number
      latestOrderDate: string
    }
  >()

  for (const row of rows) {
    const name = row.customer_name?.trim() || '未绑定客户'
    const key = row.customer_id ? `id:${row.customer_id}` : `name:${name}`
    let entry = map.get(key)
    if (!entry) {
      entry = {
        customerId: row.customer_id ?? null,
        name,
        country: row.customer_country?.trim() || null,
        received: 0,
        profit: 0,
        orderIds: new Set<string>(),
        lineCount: 0,
        latestOrderDate: row.order_date,
      }
      map.set(key, entry)
    }
    if (
      row.customer_name?.trim() &&
      (entry.name === '未绑定客户' || row.order_date >= entry.latestOrderDate)
    ) {
      entry.name = row.customer_name.trim()
      entry.latestOrderDate = row.order_date
    }
    if (row.customer_country?.trim()) entry.country = row.customer_country.trim()
    entry.received += Number(row.received_amount) || 0
    entry.profit += Number(row.profit_amount) || 0
    entry.orderIds.add(row.order_id)
    entry.lineCount += 1
  }

  return [...map.entries()]
    .map(([key, entry]) => ({
      key,
      customerId: entry.customerId,
      name: entry.name,
      country: entry.country,
      received: round4(entry.received),
      profit: round4(entry.profit),
      margin: safeMargin(entry.profit, entry.received),
      orderCount: entry.orderIds.size,
      lineCount: entry.lineCount,
    }))
    .sort((left, right) => right.received - left.received || left.name.localeCompare(right.name))
}

function buildTotals(
  rows: BusinessOrderProfitRow[],
  customers: CustomerProfitCustomer[],
): CustomerProfitTotals {
  const received = round4(customers.reduce((sum, item) => sum + item.received, 0))
  const profit = round4(customers.reduce((sum, item) => sum + item.profit, 0))
  return {
    customerCount: customers.length,
    orderCount: new Set(rows.map((row) => row.order_id)).size,
    lineCount: rows.length,
    received,
    profit,
    margin: safeMargin(profit, received),
  }
}

/** 客户集中度按排名分段统计，各段占比互不叠加。 */
const CONCENTRATION_SEGMENTS: { label: string; start: number; end: number }[] = [
  { label: 'TOP1', start: 1, end: 1 },
  { label: 'TOP2–5', start: 2, end: 5 },
  { label: 'TOP6–10', start: 6, end: 10 },
  { label: 'TOP11–20', start: 11, end: 20 },
  { label: 'TOP21–50', start: 21, end: 50 },
  { label: 'TOP51+', start: 51, end: Number.POSITIVE_INFINITY },
]

function buildConcentration(
  customers: CustomerProfitCustomer[],
  totals: CustomerProfitTotals,
): CustomerConcentrationRow[] {
  const sorted = [...customers].sort((left, right) => right.received - left.received)
  const rows: CustomerConcentrationRow[] = []
  for (const segment of CONCENTRATION_SEGMENTS) {
    if (segment.start > sorted.length) break
    const slice = sorted.slice(segment.start - 1, Math.min(segment.end, sorted.length))
    const received = slice.reduce((sum, item) => sum + item.received, 0)
    const profit = slice.reduce((sum, item) => sum + item.profit, 0)
    rows.push({
      label: segment.label,
      count: slice.length,
      received,
      profit,
      receivedShare: totals.received > 0 ? (received / totals.received) * 100 : 0,
      profitShare: totals.profit !== 0 ? (profit / totals.profit) * 100 : 0,
    })
  }
  if (rows.length > 1) {
    rows.push({
      label: '全部客户',
      count: sorted.length,
      received: totals.received,
      profit: totals.profit,
      receivedShare: totals.received > 0 ? 100 : 0,
      profitShare: totals.profit !== 0 ? 100 : 0,
    })
  }
  return rows
}

function buildQuadrant(
  customers: CustomerProfitCustomer[],
  totals: CustomerProfitTotals,
): CustomerProfitQuadrant {
  const points: CustomerQuadrantPoint[] = customers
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
    excludedCount: customers.length - points.length,
  }
}

function buildOrderTiers(
  rows: BusinessOrderProfitRow[],
  totals: CustomerProfitTotals,
): CustomerOrderTier[] {
  const orderMap = new Map<string, { received: number; profit: number }>()
  for (const row of rows) {
    const entry = orderMap.get(row.order_id) ?? { received: 0, profit: 0 }
    entry.received += Number(row.received_amount) || 0
    entry.profit += Number(row.profit_amount) || 0
    orderMap.set(row.order_id, entry)
  }
  const orders = [...orderMap.values()].sort((left, right) => left.received - right.received)
  if (orders.length === 0) return []
  const sortedAmounts = orders.map((order) => order.received)
  const thresholds = [...new Set([
    quantile(sortedAmounts, 0.25),
    quantile(sortedAmounts, 0.5),
    quantile(sortedAmounts, 0.75),
    quantile(sortedAmounts, 0.9),
  ].filter((value) => Number.isFinite(value)))]

  const tiers: CustomerOrderTier[] = []
  const bands: Array<{ min: number | null; max: number | null }> = [
    { min: null, max: thresholds[0] ?? null },
  ]
  for (let index = 1; index < thresholds.length; index += 1) {
    bands.push({ min: thresholds[index - 1], max: thresholds[index] })
  }
  bands.push({ min: thresholds[thresholds.length - 1] ?? null, max: null })

  for (let index = 0; index < bands.length; index += 1) {
    const band = bands[index]
    const bandOrders = orders.filter((order) => {
      if (band.min !== null && !(order.received > band.min)) return false
      if (band.max !== null && !(order.received <= band.max)) return false
      return true
    })
    if (bandOrders.length === 0 && thresholds.length > 1) continue
    const received = bandOrders.reduce((sum, order) => sum + order.received, 0)
    const profit = bandOrders.reduce((sum, order) => sum + order.profit, 0)
    tiers.push({
      key: `tier-${index}`,
      label: band.min === null
        ? `≤ ${formatCnyCompact(band.max ?? 0, 2)}`
        : band.max === null
          ? `> ${formatCnyCompact(band.min, 2)}`
          : `${formatCnyCompact(band.min, 2)} – ${formatCnyCompact(band.max, 2)}`,
      orderCount: bandOrders.length,
      received,
      profit,
      margin: safeMargin(profit, received),
      receivedShare: totals.received > 0 ? (received / totals.received) * 100 : 0,
    })
  }
  return tiers
}

/** 图表内的短金额；利润页表格仍使用完整金额。 */
export function formatCnyCompact(value: number, digits = 1): string {
  const sign = value < 0 ? '-' : ''
  const absolute = Math.abs(value)
  if (absolute >= 100_000_000) return `${sign}¥${(absolute / 100_000_000).toFixed(2)}亿`
  if (absolute >= 10_000) return `${sign}¥${(absolute / 10_000).toFixed(digits)}万`
  if (absolute >= 1_000) return `${sign}¥${(absolute / 1_000).toFixed(1)}千`
  return `${sign}¥${Math.round(absolute).toLocaleString('zh-CN')}`
}

/** 订单原始币种即业务线：USD=国际站，其余（CNY/未知）归入 1688。 */
export function customerBusinessLineOf(row: BusinessOrderProfitRow): CustomerBusinessLine {
  return row.order_currency === 'USD' ? 'intl' : 'cn'
}

export function filterRowsByBusinessLine(
  rows: BusinessOrderProfitRow[],
  line: CustomerBusinessLine | 'all',
): BusinessOrderProfitRow[] {
  if (line === 'all') return rows
  return rows.filter((row) => customerBusinessLineOf(row) === line)
}

const BUSINESS_LINE_LABEL: Record<CustomerBusinessLine, string> = {
  cn: '1688',
  intl: '国际站',
}

/** 按业务线汇总实收 / 利润；客户数按该业务线内去重客户计算。 */
export function summarizeCustomerBusinessLines(
  rows: BusinessOrderProfitRow[],
): CustomerBusinessLineSummary[] {
  return (['cn', 'intl'] as const).map((line) => {
    const lineRows = filterRowsByBusinessLine(rows, line)
    const customers = buildCustomers(lineRows)
    const totals = buildTotals(lineRows, customers)
    return {
      line,
      label: BUSINESS_LINE_LABEL[line],
      customerCount: totals.customerCount,
      orderCount: totals.orderCount,
      received: totals.received,
      profit: totals.profit,
      margin: totals.margin,
    }
  })
}

export function buildCustomerProfitAnalysis(rows: BusinessOrderProfitRow[]): CustomerProfitAnalysis {
  const customers = buildCustomers(rows)
  const totals = buildTotals(rows, customers)
  const concentration = buildConcentration(customers, totals)
  const top = customers[0]
  return {
    customers,
    totals,
    topCustomers: customers.slice(0, 10),
    concentration,
    quadrant: buildQuadrant(customers, totals),
    orderTiers: buildOrderTiers(rows, totals),
    businessLines: summarizeCustomerBusinessLines(rows),
    topCustomerSay: top
      ? {
          name: top.name,
          receivedShare: totals.received > 0 ? (top.received / totals.received) * 100 : 0,
          profitShare: totals.profit !== 0 ? (top.profit / totals.profit) * 100 : 0,
        }
      : null,
  }
}
