import type { BusinessOrderProfitRow } from '@/lib/business-order-profit-query'

export type ProfitExpenseCategory = string
export type ProfitExpenseScope = 'direct' | 'shared' | 'company'
export type ProfitAllocationBasis = 'revenue' | 'order_count' | 'profit' | 'manual'

export interface ProfitExpenseCategoryOption {
  code: string
  name: string
  sort_order: number
  is_active: boolean
}

export interface ProfitExpenseAllocation {
  shop_id: string | null
  shop_name: string
  ratio: number
  amount_cny: number
}

export interface ProfitExpenseEntry {
  id: string
  period: string
  category: ProfitExpenseCategory
  category_name: string
  title: string
  amount_cny: number
  scope: ProfitExpenseScope
  direct_shop_id: string | null
  allocation_basis: ProfitAllocationBasis | null
  note: string | null
  voided_at: string | null
  created_at: string
  updated_at: string
  allocations: ProfitExpenseAllocation[]
}

export interface ProfitExpenseShop {
  id: string
  name: string
  is_active: boolean
}

export interface ProfitExpenseOverview {
  entries: ProfitExpenseEntry[]
  locked: boolean
  locked_at: string | null
  shops: ProfitExpenseShop[]
  categories: ProfitExpenseCategoryOption[]
}

export interface ProfitExpensePeriodLock {
  locked: boolean
  locked_at: string | null
}

export interface ProfitExpenseYearBoard {
  entries: ProfitExpenseEntry[]
  shops: ProfitExpenseShop[]
  categories: ProfitExpenseCategoryOption[]
  locks: Record<string, ProfitExpensePeriodLock>
}

export interface ShopStat {
  shop_id: string
  shop_name: string
  revenue: number
  profit: number
  orderCount: number
}

export interface AllocationWeight {
  shop_id: string
  shop_name: string
  weight: number
}

export const ALLOCATION_BASIS_LABELS: Record<ProfitAllocationBasis, string> = {
  revenue: '按实收占比',
  profit: '按订单净利占比',
  order_count: '按订单数',
  manual: '手工指定',
}

export function round2(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

export interface ProfitExpenseTotals {
  total: number
  unallocated: number
  company: number
  byCategory: Record<string, number>
}

export function totalsFromExpenseEntries(entries: ProfitExpenseEntry[]): ProfitExpenseTotals {
  const totals: ProfitExpenseTotals = {
    total: 0,
    unallocated: 0,
    company: 0,
    byCategory: {},
  }
  for (const entry of entries) {
    totals.total += entry.amount_cny
    totals.byCategory[entry.category] =
      (totals.byCategory[entry.category] ?? 0) + entry.amount_cny
    if (entry.scope === 'company') {
      totals.company += entry.amount_cny
      continue
    }
    totals.unallocated += entry.allocations
      .filter((allocation) => !allocation.shop_id)
      .reduce((sum, allocation) => sum + allocation.amount_cny, 0)
  }
  totals.total = round2(totals.total)
  totals.unallocated = round2(totals.unallocated)
  totals.company = round2(totals.company)
  for (const code of Object.keys(totals.byCategory)) {
    totals.byCategory[code] = round2(totals.byCategory[code])
  }
  return totals
}

/** 按店铺汇总已分摊费用；未分摊（shop_id 为空）不进入任何店铺。 */
export function expenseByShop(entries: ProfitExpenseEntry[]): Map<string, number> {
  const map = new Map<string, number>()
  for (const entry of entries) {
    for (const allocation of entry.allocations) {
      if (!allocation.shop_id) continue
      map.set(
        allocation.shop_id,
        round2((map.get(allocation.shop_id) ?? 0) + allocation.amount_cny),
      )
    }
  }
  return map
}

export function shopStatsFromRows(rows: BusinessOrderProfitRow[]): ShopStat[] {
  const map = new Map<string, ShopStat>()
  const orderIdsByShop = new Map<string, Set<string>>()
  for (const row of rows) {
    const shopId = row.shop_id ?? '__unassigned__'
    const shopName = row.shop_name ?? '未分配店铺'
    const stat = map.get(shopId) ?? {
      shop_id: shopId,
      shop_name: shopName,
      revenue: 0,
      profit: 0,
      orderCount: 0,
    }
    const orderIds = orderIdsByShop.get(shopId) ?? new Set<string>()
    if (!orderIds.has(row.order_id)) {
      orderIds.add(row.order_id)
      stat.orderCount += 1
    }
    orderIdsByShop.set(shopId, orderIds)
    stat.revenue += row.received_amount
    stat.profit += row.profit_amount
    map.set(shopId, stat)
  }
  return [...map.values()].sort((a, b) => b.revenue - a.revenue)
}

export function weightsForBasis(
  stats: ShopStat[],
  basis: Exclude<ProfitAllocationBasis, 'manual'>,
  selectedShopIds: string[],
): AllocationWeight[] {
  const selected =
    selectedShopIds.length > 0 ? stats.filter((stat) => selectedShopIds.includes(stat.shop_id)) : stats
  const rawWeight = (stat: ShopStat) => {
    if (basis === 'revenue') return Math.max(0, stat.revenue)
    if (basis === 'order_count') return Math.max(0, stat.orderCount)
    return Math.max(0, stat.profit)
  }
  let weights = selected.map((stat) => ({
    shop_id: stat.shop_id,
    shop_name: stat.shop_name,
    weight: rawWeight(stat),
  }))
  if (weights.every((item) => item.weight <= 0) && basis === 'profit') {
    weights = selected.map((stat) => ({
      shop_id: stat.shop_id,
      shop_name: stat.shop_name,
      weight: Math.max(0, stat.revenue),
    }))
  }
  if (weights.every((item) => item.weight <= 0) && basis !== 'order_count') {
    weights = selected.map((stat) => ({
      shop_id: stat.shop_id,
      shop_name: stat.shop_name,
      weight: Math.max(0, stat.orderCount),
    }))
  }
  return weights.filter((item) => item.weight > 0)
}

/** 按权重分摊到分，尾差给小数部分最大的店铺，保证合计等于费用金额。 */
export function allocateByWeights(total: number, weights: AllocationWeight[]): ProfitExpenseAllocation[] {
  const totalCents = Math.round(total * 100)
  const positive = weights.filter((item) => item.weight > 0)
  if (totalCents <= 0) return []
  if (positive.length === 0) {
    return [{ shop_id: null, shop_name: '未分摊', ratio: 1, amount_cny: round2(total) }]
  }

  const weightTotal = positive.reduce((sum, item) => sum + item.weight, 0)
  const pieces = positive.map((item) => {
    const exact = (totalCents * item.weight) / weightTotal
    return { ...item, exact, cents: Math.floor(exact) }
  })
  let remainder = totalCents - pieces.reduce((sum, item) => sum + item.cents, 0)
  const byFraction = pieces
    .map((item, index) => ({ index, fraction: item.exact - item.cents }))
    .sort((a, b) => b.fraction - a.fraction)
  for (let index = 0; index < remainder; index += 1) {
    pieces[byFraction[index % byFraction.length].index].cents += 1
  }

  return pieces.map((item) => ({
    shop_id: item.shop_id,
    shop_name: item.shop_name,
    ratio: total > 0 ? item.cents / totalCents : 0,
    amount_cny: item.cents / 100,
  }))
}