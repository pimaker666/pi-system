import type { BusinessOrderProfitRow } from '@/lib/business-order-profit-query'

export const PROFIT_MONTH_CODES = [
  '01',
  '02',
  '03',
  '04',
  '05',
  '06',
  '07',
  '08',
  '09',
  '10',
  '11',
  '12',
] as const

export type ProfitMonthCode = (typeof PROFIT_MONTH_CODES)[number]

export interface ProfitRange {
  year: string
  /** 空数组表示全年；否则为 01~12 的月份代码。 */
  monthCodes: string[]
  /** 已展开的具体归属月，如 2026-01。 */
  periods: string[]
  label: string
  isFullYear: boolean
}

export interface ProfitRangeSearchParams {
  year?: string | string[]
  months?: string | string[]
  /** 兼容旧链接：单个 YYYY-MM。 */
  period?: string | string[]
}

export interface ProfitMonthStat {
  period: string
  monthCode: string
  label: string
  orderCount: number
  received: number
  profit: number
  expense: number
  netProfit: number
  netMargin: number | null
}

const round4 = (value: number) => Math.round((value + Number.EPSILON) * 10000) / 10000

function readScalar(value: string | string[] | undefined): string | null {
  const scalar = Array.isArray(value) ? value[0] : value
  const trimmed = scalar?.trim()
  return trimmed ? trimmed : null
}

export function profitMonthLabel(monthCode: string): string {
  return `${Number(monthCode)}月`
}

export function parseProfitYear(
  value: string | string[] | undefined,
  fallbackYear: string,
): string {
  const scalar = readScalar(value)
  if (!scalar || !/^\d{4}$/.test(scalar)) return fallbackYear
  const year = Number(scalar)
  return year >= 2000 && year <= 2100 ? scalar : fallbackYear
}

function normalizeMonthCode(value: string, year: string): string | null {
  const trimmed = value.trim()
  if (/^\d{4}-\d{2}$/.test(trimmed)) {
    return trimmed.startsWith(`${year}-`) ? trimmed.slice(5) : null
  }
  if (/^\d{1,2}$/.test(trimmed)) {
    const month = Number(trimmed)
    if (month >= 1 && month <= 12) return String(month).padStart(2, '0')
  }
  return null
}

/** 支持逗号分隔、重复参数和 YYYY-MM；全选 12 个月归一为「全年」空数组。 */
export function parseProfitMonths(
  value: string | string[] | undefined,
  year: string,
): string[] {
  const values = (Array.isArray(value) ? value : [value])
    .flatMap((item) => (item == null ? [] : item.split(',')))
    .map((item) => normalizeMonthCode(item, year))
    .filter((item): item is string => item !== null)
  const codes = [...new Set(values)].sort()
  return codes.length >= 12 ? [] : codes
}

export function profitPeriodsForRange(year: string, monthCodes: string[]): string[] {
  const codes = monthCodes.length > 0 ? monthCodes : [...PROFIT_MONTH_CODES]
  return codes.map((code) => `${year}-${code}`)
}

export function profitRangeLabel(year: string, monthCodes: string[]): string {
  if (monthCodes.length === 0) return `${year}年全年`
  return `${year}年 ${monthCodes.map((code) => Number(code)).join('、')}月`
}

export function parseProfitRange(
  input: ProfitRangeSearchParams,
  fallbackYear: string,
): ProfitRange {
  const yearValue = readScalar(input.year)
  const monthsValue = readScalar(input.months)
  const legacyPeriod = readScalar(input.period)

  let year = parseProfitYear(input.year, fallbackYear)
  let monthCodes: string[]

  // 旧链接只带 period=YYYY-MM：既决定年份，也决定单月范围。
  if (
    !yearValue &&
    !monthsValue &&
    legacyPeriod &&
    /^\d{4}-\d{2}$/.test(legacyPeriod)
  ) {
    year = legacyPeriod.slice(0, 4)
    monthCodes = [legacyPeriod.slice(5)]
  } else {
    monthCodes = parseProfitMonths(input.months, year)
  }

  return {
    year,
    monthCodes,
    periods: profitPeriodsForRange(year, monthCodes),
    label: profitRangeLabel(year, monthCodes),
    isFullYear: monthCodes.length === 0,
  }
}

export function filterProfitRowsByPeriods(
  rows: BusinessOrderProfitRow[],
  periods: string[],
): BusinessOrderProfitRow[] {
  const allowed = new Set(periods)
  return rows.filter((row) => allowed.has(row.profit_period))
}

export interface ProfitColumnFilters {
  /** 发货分类原始值（stock/custom/…）；空串代表未分类。 */
  categories?: string[]
  /** 店铺名（已 trim）。 */
  shops?: string[]
  /** 业务员姓名（已 trim）。 */
  salespeople?: string[]
}

/**
 * 明细表「分类 / 店铺 / 业务员」三列的多选筛选，页面与导出共用同一口径：
 * 某一列未选中任何项时不限制该列；店铺/业务员按 trim 后比较，分类空值按空串匹配。
 */
export function filterProfitRowsByColumns(
  rows: BusinessOrderProfitRow[],
  filters: ProfitColumnFilters,
): BusinessOrderProfitRow[] {
  const categories = new Set(filters.categories ?? [])
  const shops = new Set(filters.shops ?? [])
  const salespeople = new Set(filters.salespeople ?? [])
  if (categories.size === 0 && shops.size === 0 && salespeople.size === 0) return rows
  return rows.filter((row) => {
    if (categories.size > 0 && !categories.has(row.shipping_category ?? '')) return false
    if (shops.size > 0 && !shops.has((row.shop_name ?? '').trim())) return false
    if (salespeople.size > 0 && !salespeople.has((row.salesperson_name ?? '').trim())) return false
    return true
  })
}

export function profitExpenseByPeriod(
  entries: Array<{ period: string; amount_cny: number }>,
): Map<string, number> {
  const map = new Map<string, number>()
  for (const entry of entries) {
    map.set(entry.period, round4((map.get(entry.period) ?? 0) + entry.amount_cny))
  }
  return map
}

/** 按选定月份生成年度月度序列；没有订单的月份也保留一行。 */
export function summarizeProfitByMonth(
  rows: BusinessOrderProfitRow[],
  periods: string[],
  expenseByPeriod: Map<string, number>,
): ProfitMonthStat[] {
  const stats = new Map<
    string,
    {
      orderIds: Set<string>
      received: number
      profit: number
    }
  >()
  for (const period of periods) {
    stats.set(period, { orderIds: new Set(), received: 0, profit: 0 })
  }
  for (const row of rows) {
    const stat = stats.get(row.profit_period)
    if (!stat) continue
    stat.orderIds.add(row.order_id)
    stat.received += row.received_amount
    stat.profit += row.profit_amount
  }

  return [...periods].sort().map((period) => {
    const stat = stats.get(period) ?? { orderIds: new Set(), received: 0, profit: 0 }
    const expense = expenseByPeriod.get(period) ?? 0
    const received = round4(stat.received)
    const profit = round4(stat.profit)
    const netProfit = round4(profit - expense)
    return {
      period,
      monthCode: period.slice(5),
      label: profitMonthLabel(period.slice(5)),
      orderCount: stat.orderIds.size,
      received,
      profit,
      expense: round4(expense),
      netProfit,
      netMargin: received > 0 ? netProfit / received : null,
    }
  })
}

/** 年度下拉：以当前年份为锚点向前取若干年，并保证 URL 里的年份始终可选。 */
export function profitYearOptions(
  currentYear: string,
  selectedYear: string,
  span = 5,
): string[] {
  const start = Number(currentYear)
  const years = new Set<string>([selectedYear])
  for (let index = 0; index <= span; index += 1) {
    years.add(String(start - index))
  }
  return [...years].sort((a, b) => b.localeCompare(a))
}

export const PROFIT_SORT_KEYS = [
  'received_amount',
  'product_cost',
  'freight_cost',
  'product_commission_amount',
  'salesperson_commission_amount',
  'supervisor_commission_amount',
  'freight_commission_amount',
  'fee_amount',
  'profit_amount',
  'profit_rate',
  'product_profit_rate',
] as const

export type ProfitSortKey = (typeof PROFIT_SORT_KEYS)[number]

export type ProfitSortDirection = 'asc' | 'desc'

/**
 * 利润率与表格展示口径一致：实收为 0 时无有效分母，返回 null（页面显示 —）；
 * 实收大于 0 时保留负利润率，亏损不做截断。
 */
export function profitRatePercent(row: BusinessOrderProfitRow): number | null {
  if (!Number.isFinite(row.received_amount) || row.received_amount <= 0) return null
  return (row.profit_amount / row.received_amount) * 100
}

/**
 * 产品净利率：(产品实收 − 产品成本 − 产品提成) / 产品实收。
 * 只看产品本身，剔除运费和订单手续费；口径与订单利润率保持一致。
 */
export function productProfitRatePercent(row: BusinessOrderProfitRow): number | null {
  const revenue = row.product_received_amount
  if (!Number.isFinite(revenue) || revenue <= 0) return null
  const profit = revenue - row.product_cost - row.product_commission_amount
  return (profit / revenue) * 100
}

function sortValue(row: BusinessOrderProfitRow, key: ProfitSortKey): number {
  if (key === 'profit_rate') {
    const value = profitRatePercent(row)
    return value === null ? Number.NEGATIVE_INFINITY : value
  }
  if (key === 'product_profit_rate') {
    const value = productProfitRatePercent(row)
    return value === null ? Number.NEGATIVE_INFINITY : value
  }
  return row[key]
}

/** 明细表按数字列排序；无有效利润率的行按最低值参与排序。 */
export function sortProfitRows(
  rows: BusinessOrderProfitRow[],
  key: ProfitSortKey,
  direction: ProfitSortDirection,
): BusinessOrderProfitRow[] {
  const factor = direction === 'asc' ? 1 : -1
  return [...rows].sort((left, right) => {
    const leftValue = sortValue(left, key)
    const rightValue = sortValue(right, key)
    if (leftValue === rightValue) return 0
    return (leftValue - rightValue) * factor
  })
}
